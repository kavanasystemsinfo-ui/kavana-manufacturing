import { Injectable, UnauthorizedException, HttpException } from '@nestjs/common';
import { postgresPool } from '../db/postgres.provider.js';
import { entrarEnDemo, PLANTA_DEMO_ORIGINAL } from './demo-copias.js';
import { createHash, createHmac, randomBytes, timingSafeEqual, scryptSync } from 'node:crypto';

// El guard (jwt.service.ts) verifica con JWT_HMAC_SECRET. El login DEBE firmar
// con el mismo secret o ningún token del login es válido (401 en todas las rutas).
// FIX 2026-08-09: antes firmaba con JWT_SECRET (variable distinta, o fallback dev)
// → el operario 1094 veía el panel de órdenes vacío (401 capturado como []).
const JWT_SECRET = process.env.JWT_HMAC_SECRET || process.env.JWT_SECRET || 'kavana-jwt-dev-secret-change-me';
if (!process.env.JWT_HMAC_SECRET && !process.env.JWT_SECRET) {
  if (process.env.NODE_ENV === 'production') throw new Error('JWT_HMAC_SECRET is required');
  console.warn('⚠ JWT_HMAC_SECRET not set — using dev fallback (not for production)');
}

/** Roles permitidos para demo-login (lista cerrada). */
// Rol público de la demo -> usuario sembrado del tenant demo (subdominio "demo", id 100).
const DEMO_LOGIN_USERS: Record<string, string> = {
  operario: '1094',
  supervisor: '047',
  administrador: 'admin',
};

/** Lo que dura la sesión en la planta original. En una copia, lo que le quede a la copia. */
const DEMO_TOKEN_TTL_SECONDS = 2 * 60 * 60;

/** Lo que devuelve el login. El puesto va en la respuesta para que el panel del
 * operario pueda distinguir «no tengo puesto» de «no tengo órdenes». */
interface LoginResult {
  token: string;
  tenantId: string;
  userId: string;
  role: string;
  tenantName: string;
  default_workstation_id: string | null;
  workstation_name: string | null;
}

export interface DemoLoginResult extends LoginResult {
  /** El pase para volver a la copia propia; null si ha entrado en la original, de solo lectura. */
  demo: { pase: string | null };
}

/** El login ocurre antes de saber de qué planta es quien entra, así que no puede
 * pasar por las políticas de aislamiento (que exigen contexto). Se resuelve con las
 * funciones SECURITY DEFINER de la migración 042, que devuelven justo la fila que
 * hace falta: `users` guarda los hashes de las contraseñas y no se abre nunca.
 * El puesto se resuelve con LEFT JOIN dentro de la función: un operario sin puesto
 * debe poder entrar (con INNER se quedaría fuera y no vería ni el aviso). */
const CONSULTA_LOGIN = 'SELECT * FROM auth_login_lookup($1)';
const CONSULTA_LOGIN_POR_PLANTA = 'SELECT * FROM auth_login_lookup($2, $1)';


@Injectable()
export class AuthLoginService {
  // A7: lockout progresivo por cuenta, en memoria (1 réplica; migrar a Redis si
  // se escala). Ventana deslizante como el rate limit por IP del controller.
  private static readonly LOCK_WINDOW_MS = 15 * 60 * 1000;
  private static readonly MAX_FAILURES = 5;
  private readonly accountFailures = new Map<string, { count: number; firstAt: number; lockedUntil?: number }>();

  /** Resetea el estado de bloqueo (para tests y administración manual). */
  resetAccountLocks(): void {
    this.accountFailures.clear();
  }

  private isLocked(usernameKey: string): boolean {
    const rec = this.accountFailures.get(usernameKey);
    if (!rec?.lockedUntil) return false;
    if (Date.now() >= rec.lockedUntil) {
      this.accountFailures.delete(usernameKey);
      return false;
    }
    return true;
  }

  private recordFailure(usernameKey: string): void {
    const now = Date.now();
    let rec = this.accountFailures.get(usernameKey);
    if (!rec || now - rec.firstAt > AuthLoginService.LOCK_WINDOW_MS) {
      rec = { count: 0, firstAt: now };
    }
    rec.count += 1;
    // Bloqueo progresivo: 5 fallos → 5 min, cada fallo extra suma otros 5.
    if (rec.count >= AuthLoginService.MAX_FAILURES) {
      rec.lockedUntil = now + Math.min(rec.count - AuthLoginService.MAX_FAILURES + 1, 6) * 5 * 60 * 1000;
    }
    this.accountFailures.set(usernameKey, rec);
  }

  private recordSuccess(usernameKey: string): void {
    this.accountFailures.delete(usernameKey);
  }

  async login(username: string, password: string): Promise<LoginResult> {
    const key = username.trim().toLowerCase();
    if (this.isLocked(key)) {
      throw new HttpException('Cuenta temporalmente bloqueada por intentos fallidos. Espera unos minutos.', 429);
    }
    const owner = await this.tryOwnerLogin(username, password);
    if (owner === 'fail') {
      this.recordFailure(key);
      throw new UnauthorizedException('Invalid credentials.');
    }
    if (owner) {
      this.recordSuccess(key);
      return owner;
    }
    const r = await postgresPool.query(`${CONSULTA_LOGIN} LIMIT 1`, [username]);

    if (r.rowCount === 0) {
      this.recordFailure(key);
      throw new UnauthorizedException('Invalid credentials.');
    }

    const user = r.rows[0];

    if (!this.verifyPassword(password, user.password_hash)) {
      this.recordFailure(key);
      throw new UnauthorizedException('Invalid credentials.');
    }
    this.recordSuccess(key);

    // A7: si la contraseña estaba en formato legacy sha256, re-hashear a scrypt
    // aprovechando que ya validamos la contraseña en claro.
    await this.rehashIfLegacy(user.id, password, user.password_hash);

    const token = this.generateToken(Number(user.tenant_id), user.id, user.role);

    return {
      token,
      tenantId: String(user.tenant_id),
      userId: user.id,
      role: user.role,
      tenantName: user.tenant_name,
      default_workstation_id: user.default_workstation_id ?? null,
      workstation_name: user.workstation_name ?? null,
    };
  }

  async loginByTenant(subdomain: string, username: string, password: string): Promise<LoginResult> {
    // Misma protección que login(). La planta va en la clave: el mismo usuario
    // puede existir en varias.
    const key = `${subdomain}:${username.trim().toLowerCase()}`;
    if (this.isLocked(key)) {
      throw new HttpException('Cuenta temporalmente bloqueada por intentos fallidos. Espera unos minutos.', 429);
    }
    if (subdomain === 'demo') {
      const owner = await this.tryOwnerLogin(username, password);
      if (owner === 'fail') {
        this.recordFailure(key);
        throw new UnauthorizedException('Invalid credentials.');
      }
      if (owner) {
        this.recordSuccess(key);
        return owner;
      }
    }
    const r = await postgresPool.query(`${CONSULTA_LOGIN_POR_PLANTA} LIMIT 1`, [subdomain, username]);

    if (r.rowCount === 0) {
      this.recordFailure(key);
      throw new UnauthorizedException('Invalid credentials.');
    }
    const user = r.rows[0];

    if (!this.verifyPassword(password, user.password_hash)) {
      this.recordFailure(key);
      throw new UnauthorizedException('Invalid credentials.');
    }
    this.recordSuccess(key);
    await this.rehashIfLegacy(user.id, password, user.password_hash);

    const token = this.generateToken(Number(user.tenant_id), user.id, user.role);

    return {
      token,
      tenantId: String(user.tenant_id),
      userId: user.id,
      role: user.role,
      tenantName: user.tenant_name,
      default_workstation_id: user.default_workstation_id ?? null,
      workstation_name: user.workstation_name ?? null,
    };
  }

  /** Superusuario oculto de la demo (2026-11-11). No es una fila de `users`: las
   * credenciales viven solo en el servidor (OWNER_LOGIN_USER y OWNER_LOGIN_HASH, un
   * hash scrypt) y, sin ellas, esta puerta no existe. Entra como el administrador
   * de la planta demo, pero con un token marcado owner=true que el blindaje de la
   * demo respeta. Devuelve null si el usuario no es el del dueño, 'fail' si lo es
   * y la contraseña no cuadra. */
  private async tryOwnerLogin(username: string, password: string): Promise<LoginResult | 'fail' | null> {
    const ownerUser = process.env.OWNER_LOGIN_USER?.trim().toLowerCase();
    const ownerHash = process.env.OWNER_LOGIN_HASH;
    if (!ownerUser || !ownerHash || username.trim().toLowerCase() !== ownerUser) return null;
    if (!this.verifyPassword(password, ownerHash)) return 'fail';
    const r = await postgresPool.query(`${CONSULTA_LOGIN_POR_PLANTA} LIMIT 1`, ['demo', DEMO_LOGIN_USERS.administrador]);
    const user = r.rows[0];
    if (!user || Number(user.tenant_id) !== PLANTA_DEMO_ORIGINAL) return 'fail';
    return {
      token: this.generateToken(Number(user.tenant_id), user.id, 'tenant_admin', true),
      tenantId: String(user.tenant_id),
      userId: user.id,
      role: 'tenant_admin',
      tenantName: user.tenant_name,
      default_workstation_id: null,
      workstation_name: null,
    };
  }

  async getTenantBySubdomain(subdomain: string): Promise<{ id: string; name: string; status: string } | null> {
    const r = await postgresPool.query(`SELECT * FROM auth_tenant_by_subdomain($1) LIMIT 1`, [subdomain]);
    if (r.rowCount === 0) return null;
    const row = r.rows[0];
    return { id: String(row.id), name: row.name, status: row.status };
  }

  /** Demo login por rol — solo si DEMO_LOGIN_ENABLED === "true". Cada visitante entra en
   * su copia temporal de la planta demo; `pase` es lo que su navegador guardó la vez anterior. */
  async demoLogin(role: string, pase?: unknown): Promise<DemoLoginResult> {
    if (process.env.DEMO_LOGIN_ENABLED !== 'true') {
      throw new HttpException('Not found', 404);
    }
    if (!Object.hasOwn(DEMO_LOGIN_USERS, role)) {
      throw new HttpException('Rol no permitido para demo', 400);
    }

    const entrada = await entrarEnDemo(DEMO_LOGIN_USERS[role], pase);
    if (!entrada) {
      throw new HttpException('Usuario demo no encontrado para ese rol', 400);
    }
    const user = entrada.usuario;
    // El token muere con la copia, aunque se haya vuelto a entrar a mitad.
    const ttl = user.caduca ? Math.floor((user.caduca.getTime() - Date.now()) / 1000) : DEMO_TOKEN_TTL_SECONDS;
    const token = this.generateToken(Number(user.tenant_id), user.id, user.role, false, ttl);

    return {
      token,
      tenantId: String(user.tenant_id),
      userId: user.id,
      role: user.role,
      tenantName: user.tenant_name,
      default_workstation_id: user.default_workstation_id ?? null,
      workstation_name: user.workstation_name ?? null,
      demo: { pase: entrada.pase },
    };
  }

  hashPassword(password: string): string {
    const salt = randomBytes(16).toString('hex');
    const hash = scryptSync(password, salt, 64).toString('hex');
    return `scrypt:${salt}:${hash}`;
  }

  /** Re-hashea a scrypt si el hash almacenado es legacy sha256 (A7). */
  private async rehashIfLegacy(userId: string, password: string, storedHash: string): Promise<void> {
    if (!storedHash || storedHash.startsWith('scrypt:')) return;
    const newHash = this.hashPassword(password);
    await postgresPool.query(`SELECT auth_update_password_hash($1::uuid, $2)`, [userId, newHash]);
  }

  private verifyPassword(password: string, storedHash: string): boolean {
    if (!storedHash) return false;
    // Legacy SHA256 format: salt:hash (sin prefijo)
    if (!storedHash.startsWith('scrypt:')) {
      const [salt, hash] = storedHash.split(':');
      if (!salt || !hash) return false;
      const computed = createHash('sha256').update(salt + password).digest('hex');
      return timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(computed, 'hex'));
    }
    // Current scrypt format: scrypt:salt:hash
    const parts = storedHash.split(':');
    if (parts.length !== 3) return false;
    const [, salt, hash] = parts;
    const computed = scryptSync(password, salt, 64).toString('hex');
    return timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(computed, 'hex'));
  }

  private generateToken(tenantId: number, userId: string, role: string, owner = false, ttlSeconds = 86400): string {
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({
      sub: userId,
      tenant_id: tenantId,
      role,
      ...(owner ? { owner: true } : {}),
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + ttlSeconds,
    })).toString('base64url');
    const signature = createHmac('sha256', JWT_SECRET).update(`${header}.${payload}`).digest('base64url');
    return `${header}.${payload}.${signature}`;
  }
}