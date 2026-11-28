import { readModelConfig } from "../../server/configStore.js";
import { resolveModelRoute } from "../../server/modelRouting.js";
import { callStructured } from "../../server/modelClient.js";
import { shutdownAgyAcpDaemon } from "../../server/agyAcpClient.js";

async function main() {
  // Strip host-injected env vars so agy acp hits Windows Credential Manager (cloudstayapi@gmail.com)
  for (const key of ["AGY_ACP_FORCE_FILE_STORAGE", "SSH_CONNECTION", "SSH_CLIENT", "SSH_TTY", "GEMINI_HOME"]) {
    delete process.env[key];
  }
  const cfg = await readModelConfig();
  if (!cfg) throw new Error("No model config");

  const route = resolveModelRoute(cfg, "cohort_learning_analytics");
  console.log("[probe] Testing cohort_learning_analytics route:", route.model, route.config.baseUrl);
  const t0 = Date.now();
  try {
    const res = await callStructured(
      { ...route.config, timeoutMs: 45_000, maxRetries: 0 },
      {
        model: route.model,
        routeKey: "cohort_learning_analytics",
        system: "Return strict JSON only.",
        prompt: "Return {\"ok\":true,\"note\":\"pong\"}",
        schemaName: "judge_probe_v1",
        schema: {
          type: "object",
          additionalProperties: false,
          required: ["ok", "note"],
          properties: { ok: { type: "boolean" }, note: { type: "string" } }
        },
        reasoningEffort: "low"
      }
    );
    console.log("[probe] AGY ACP SUCCESS:", JSON.stringify(res.data), `(${Date.now() - t0} ms)`);
  } catch (err) {
    console.error("[probe] AGY ACP FAILED:", err instanceof Error ? err.message : String(err));
  } finally {
    shutdownAgyAcpDaemon();
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[probe] Fatal:", err);
    shutdownAgyAcpDaemon();
    process.exit(1);
  });
