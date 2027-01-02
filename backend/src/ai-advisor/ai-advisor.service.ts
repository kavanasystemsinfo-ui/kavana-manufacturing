import { Injectable, Logger } from '@nestjs/common';
import { getTenantContext } from '../auth/tenant-context.storage.js';
import { postgresPool } from '../db/postgres.provider.js';
import { tenantQuery } from '../db/tenant-query.js';
import { tracePrompt } from '../telemetry/metrics.js';
import { versionContext, ContextVersion } from './context-version.js';
import { estimateCostCents, formatCost } from './cost-tracking.js';
import { esOpenRouter, modelosGratis } from './modelos-gratis.js';
import { OeeService } from '../oee/oee.service.js';

interface ContextBundle {
  orders: string;
  models: string;
  oee: string;
  quality: string;
  workblocks: string;
}

interface CacheEntry {
  answer: string;
  engine: string;
  contextVersion: ContextVersion;
  cachedAt: number;
}

@Injectable()
export class AiAdvisorService {
  private readonly logger = new Logger(AiAdvisorService.name);
  private readonly cache = new Map<string, CacheEntry>();
  private readonly CACHE_TTL_MS = 60_000; // 1 minuto

  constructor(private readonly oeeService: OeeService) {}

  /** Con la planta dentro: la misma pregunta en otra planta tiene otra respuesta. */
  private getCacheKey(tenantId: bigint, question: string, contextFilter?: { order_id?: string; workstation_id?: string; model_id?: string }): string {
    const filterKey = contextFilter ? JSON.stringify(contextFilter) : '';
    return `${tenantId}|${question.toLowerCase().trim()}|${filterKey}`;
  }

  async ask(question: string, contextFilter?: { order_id?: string; workstation_id?: string; model_id?: string }): Promise<{ answer: string; engine: string; contextVersion: ContextVersion }> {
    const ctx = getTenantContext();
    const startTime = Date.now();

    // Cache check: misma pregunta mismo contexto = respuesta en caché
    const cacheKey = this.getCacheKey(ctx.tenantId, question, contextFilter);
    const cached = this.cache.get(cacheKey);
    if (cached && (Date.now() - cached.cachedAt) < this.CACHE_TTL_MS) {
      this.logger.log(`AI advisor cache hit: ${question.slice(0, 50)}...`);
      return { answer: cached.answer, engine: `${cached.engine} (cached)`, contextVersion: cached.contextVersion };
    }

    // 1. Gather context from manufacturing data
    const bundle = await this.gatherContext(String(ctx.tenantId), contextFilter);

    // 2. Versionar el contexto para trazabilidad
    const contextJSON = JSON.stringify(bundle);
    const ordersParsed = JSON.parse(bundle.orders);
    const oeeParsed = JSON.parse(bundle.oee);
    const qualityParsed = JSON.parse(bundle.quality);
    const wbParsed = JSON.parse(bundle.workblocks);
    const cv = versionContext(
      String(ctx.tenantId),
      contextJSON,
      Array.isArray(ordersParsed) ? ordersParsed.length : 0,
      Array.isArray(oeeParsed) ? oeeParsed.length : 0,
      Array.isArray(qualityParsed) ? qualityParsed.length : 0,
      Array.isArray(wbParsed) ? wbParsed.length : 0,
    );

    // 3. Build prompt with grounded context
    const prompt = this.buildPrompt(question, bundle);

    // 4. Call LLM
    try {
      const answer = await this.callLLM(prompt, cv);
      const latency = Date.now() - startTime;
      const engine = process.env.LLM_PROVIDER || 'openrouter';
      this.logger.log(`AI advisor: ${question.slice(0, 50)}... (${latency}ms, ctx=${cv.hash}, engine=${engine}, tenant ${ctx.tenantId})`);
      // Almacenar en caché
      this.cache.set(cacheKey, { answer, engine, contextVersion: cv, cachedAt: Date.now() });
      return { answer, engine, contextVersion: cv };
    } catch (err) {
      this.logger.warn(`AI advisor fallback (LLM error): ${err instanceof Error ? err.message : String(err)}`);
      return {
        answer: 'No pude consultar el asistente IA en este momento. Verifica la conexión e inténtalo de nuevo.',
        engine: 'offline',
        contextVersion: cv,
      };
    }
  }

  private async gatherContext(tenantId: string, filter?: { order_id?: string; workstation_id?: string; model_id?: string }): Promise<ContextBundle> {
    const pool = postgresPool;

    // Orders context
    const orders = await tenantQuery(
      pool,
      `SELECT o.id, o.code, o.status, o.quantity, o.produced_quantity, o.defect_quantity,
              o.created_at, o.updated_at,
              COALESCE(mm.name, 'sin modelo') as model_name,
              COALESCE(w.name, 'sin puesto') as workstation_name
       FROM orders o
       LEFT JOIN manufacturing_models mm ON mm.tenant_id = o.tenant_id AND mm.id = o.model_id
       LEFT JOIN workstations w ON w.tenant_id = o.tenant_id AND w.id = o.workstation_id
       WHERE o.tenant_id = get_current_tenant()
       ${filter?.order_id ? 'AND o.id = $1' : ''}
       ORDER BY o.created_at DESC LIMIT 10`,
      filter?.order_id ? [filter.order_id] : [],
    );

    // Manufacturing models
    const models = await tenantQuery(
      pool,
      `SELECT id, name, unit_of_measure, target_rate
       FROM manufacturing_models
       WHERE tenant_id = get_current_tenant()
       ${filter?.model_id ? 'AND id = $1' : ''}
       ORDER BY name`,
      filter?.model_id ? [filter.model_id] : [],
    );

    // OEE por puesto de los últimos 7 días, calculado en vivo con la MISMA
    // función que usa el panel. Antes se leía la tabla histórica, y esa tabla
    // solo se llena cuando alguien lanza el recálculo (hoy nadie lo hace), así
    // que el asistente podía estar citando números de la última vez que se
    // ejecutó, con un rendimiento fijo del 0,85.
    const hasta = new Date();
    const desde = new Date(hasta.getTime() - 7 * 24 * 3600 * 1000);
    const oeePorPuesto = await this.oeeService.getOeeByWorkstation(
      desde.toISOString(),
      hasta.toISOString(),
    );
    const oee = {
      rows: filter?.workstation_id
        ? oeePorPuesto.filter((puesto) => puesto.workstation_id === filter.workstation_id)
        : oeePorPuesto,
    };

    // Quality issues
    const quality = await tenantQuery(
      pool,
      `SELECT qc.id, qc.order_id, qc.defect_type, qc.defect_count, qc.notes, qc.created_at,
              o.code as order_code
       FROM quality_checks qc
       JOIN orders o ON o.tenant_id = qc.tenant_id AND o.id = qc.order_id
       WHERE qc.tenant_id = get_current_tenant()
         AND qc.created_at >= NOW() - INTERVAL '7 days'
       ORDER BY qc.created_at DESC LIMIT 10`,
    );

    // Recent work blocks
    const workblocks = await tenantQuery(
      pool,
      `SELECT wb.id, wb.type, wb.start_time, wb.end_time, wb.downtime_reason,
              wb.produced_quantity, wb.defect_quantity,
              ws.name as workstation_name,
              o.code as order_code
       FROM production_work_blocks wb
       JOIN workstations ws ON ws.tenant_id = wb.tenant_id AND ws.id = wb.workstation_id
       JOIN orders o ON o.tenant_id = wb.tenant_id AND o.id = wb.order_id
       WHERE wb.tenant_id = get_current_tenant()
         AND wb.start_time >= NOW() - INTERVAL '7 days'
       ORDER BY wb.start_time DESC LIMIT 15`,
    );

    return {
      orders: JSON.stringify(orders.rows, null, 2),
      models: JSON.stringify(models.rows, null, 2),
      oee: JSON.stringify(oee.rows, null, 2),
      quality: JSON.stringify(quality.rows, null, 2),
      workblocks: JSON.stringify(workblocks.rows, null, 2),
    };
  }

  private buildPrompt(question: string, ctx: ContextBundle): string {
    return [
      'Eres un advisor técnico especializado en manufactura industrial.',
      'Formas parte del sistema MES Kavana Manufacturing.',
      '',
      'REGLAS:',
      '1. Responde SIEMPRE basándote ÚNICAMENTE en los datos de producción proporcionados abajo.',
      '2. Si los datos no contienen suficiente información para responder, di exactamente eso.',
      '3. Usa lenguaje claro que un operario de planta o supervisor entienda.',
      '4. Cuando sea relevante, incluye datos numéricos concretos de las órdenes, OEE o calidad.',
      '5. Si la pregunta sugiere un problema, ofrece causas posibles y pasos de acción.',
      '6. Responde en español.',
      '7. En órdenes y bloques de trabajo, produced_quantity son las piezas BUENAS y defect_quantity las defectuosas, aparte. Fabricado = buenas + defectuosas; calidad = buenas / fabricado.',
      '',
      '=== DATOS DE PRODUCCIÓN (contexto) ===',
      '',
      '--- Órdenes activas/recientes ---',
      ctx.orders,
      '',
      '--- Modelos de fabricación ---',
      ctx.models,
      '',
      '--- OEE por puesto (últimos 7 días, en porcentaje) ---',
      ctx.oee,
      '',
      '--- Incidencias de calidad (últimos 7 días) ---',
      ctx.quality,
      '',
      '--- Bloques de trabajo (últimos 7 días) ---',
      ctx.workblocks,
      '',
      '=== PREGUNTA DEL OPERARIO ===',
      question,
    ].join('\n');
  }

  private async callLLM(prompt: string, cv?: ContextVersion): Promise<string> {
    // Provider selection: ollama, vllm, nvidia, openrouter, openai, deepseek
    const provider = (process.env.LLM_PROVIDER || 'openrouter').toLowerCase();

    // Provider → env-var lookup (extensible sin cambiar lógica)
    const KEY_MAP: Record<string, string> = {
      nvidia: 'NVIDIA_API_KEY',
      openai: 'OPENAI_API_KEY',
      openrouter: 'OPENROUTER_API_KEY',
      deepseek: 'DEEPSEEK_API_KEY',
    };
    const apiKey = (provider === 'ollama' || provider === 'vllm')
      ? 'ollama'
      : process.env[KEY_MAP[provider] || 'OPENROUTER_API_KEY']
        || process.env.OPENROUTER_API_KEY
        || process.env.OPENAI_API_KEY
        || process.env.DEEPSEEK_API_KEY;

    const baseUrl = process.env.LLM_BASE_URL || {
      ollama: 'http://localhost:11434/v1',
      vllm: 'http://localhost:8000/v1',
      nvidia: 'https://integrate.api.nvidia.com/v1',
      openrouter: 'https://openrouter.ai/api/v1',
      openai: 'https://api.openai.com/v1',
      deepseek: 'https://api.deepseek.com/v1',
    }[provider] || 'https://openrouter.ai/api/v1';

    const modeloConfigurado = process.env.LLM_MODEL || {
      ollama: 'llama3.1:8b',
      vllm: 'mistralai/Mistral-7B-Instruct-v0.3',
      nvidia: 'meta/llama-3.1-8b-instruct',
      openrouter: 'poolside/laguna-s-2.1:free',
      openai: 'gpt-4o-mini',
      deepseek: 'deepseek-chat',
    }[provider] || 'poolside/laguna-s-2.1:free';

    // Modelo gratuito de respaldo (mismo patrón que RouteAI/Warehouse: si el
    // principal falla, reintentar con el modelo free antes de rendirse).
    // En OpenRouter solo modelos gratuitos (política T-061): el principal y un respaldo distinto.
    const gratis = esOpenRouter(baseUrl) ? modelosGratis(process.env.LLM_MODEL, process.env.LLM_MODEL_FREE) : [];
    const model = esOpenRouter(baseUrl) ? gratis[0] : modeloConfigurado;
    const MODELO_FREE = esOpenRouter(baseUrl) ? (gratis[1] ?? gratis[0]) : (process.env.LLM_MODEL_FREE || modeloConfigurado);

    if (!apiKey) {
      throw new Error(`API key no configurada para provider "${provider}". Configura ${provider.toUpperCase()}_API_KEY en .env`);
    }

    // ── OpenTelemetry: trace + métricas de este prompt ──
    const ctx = getTenantContext();
    const ctxChunks = (prompt.match(/\n--- /g) || []).length;
    const tp = tracePrompt({
      provider,
      model,
      question: prompt.split('=== PREGUNTA DEL OPERARIO ===')[1]?.trim() || prompt.slice(0, 200),
      context_chunks: ctxChunks,
      tenant_id: String(ctx.tenantId),
      context_version: cv?.hash,
    });

    try {
      const { default: openai } = await import('openai');
      const client = new openai.OpenAI({ apiKey, baseURL: baseUrl });

      const response = await client.chat.completions.create({
        model,
        messages: [
          { role: 'system', content: prompt.split('=== PREGUNTA DEL OPERARIO ===')[0] },
          { role: 'user', content: prompt.split('=== PREGUNTA DEL OPERARIO ===')[1] || prompt },
        ],
        temperature: 0.2,
        max_tokens: 800,
        ...(esOpenRouter(baseUrl) ? { reasoning: { enabled: false } } : {}),
      });

      const answer = response.choices[0]?.message?.content || 'No se pudo generar una respuesta.';
      const tokensIn = response.usage?.prompt_tokens ?? 0;
      const tokensOut = response.usage?.completion_tokens ?? 0;
      const costCents = estimateCostCents(model, Number(tokensIn), Number(tokensOut));

      tp.ok({
        tokensIn: Number(tokensIn),
        tokensOut: Number(tokensOut),
        costCents,
      });

      this.logger.log(`LLM call: provider=${provider}, tokens=${tokensIn}/${tokensOut}, cost=${formatCost(costCents)}`);
      return answer;
    } catch (err) {
      // Fallback al modelo gratuito (mismo patrón que RouteAI/Warehouse): si el
      // principal falla (rate limit, saturación), reintentar con gpt-oss-20b:free
      if (model !== MODELO_FREE) {
        this.logger.warn(`LLM ${model} falló (${err instanceof Error ? err.message : String(err)}), reintentando con ${MODELO_FREE}`);
        try {
          const { default: openai } = await import('openai');
          const client = new openai.OpenAI({ apiKey, baseURL: baseUrl });
          const response = await client.chat.completions.create({
            model: MODELO_FREE,
            messages: [
              { role: 'system', content: prompt.split('=== PREGUNTA DEL OPERARIO ===')[0] },
              { role: 'user', content: prompt.split('=== PREGUNTA DEL OPERARIO ===')[1] || prompt },
            ],
            temperature: 0.2,
            max_tokens: 800,
            ...(esOpenRouter(baseUrl) ? { reasoning: { enabled: false } } : {}),
          });
          const answer = response.choices[0]?.message?.content || 'No se pudo generar una respuesta.';
          tp.ok({ tokensIn: 0, tokensOut: 0, costCents: 0 });
          return answer;
        } catch (err2) {
          tp.error(err2);
          throw err2;
        }
      }
      tp.error(err);
      throw err;
    }
  }
}
