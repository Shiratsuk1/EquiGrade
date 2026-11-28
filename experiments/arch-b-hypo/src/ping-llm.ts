import { callRealLlmJson, resolveExperimentEndpoint } from "./llm-client.ts";

async function main() {
  const eps = await resolveExperimentEndpoint();
  console.log("Resolved endpoints:", eps.map((e) => ({ id: e.endpointId, name: e.endpointName, model: e.model })));
  for (const ep of eps) {
    try {
      const r = await callRealLlmJson<{ ok: boolean; echo: string }>({
        endpoint: ep,
        system: "Output strict JSON only.",
        prompt: "Return {\"ok\": true, \"echo\": \"pong\"}",
        maxTokens: 256,
        timeoutMs: 20_000
      });
      console.log("PING OK:", ep.endpointId, ep.model, `${r.durationMs}ms`, r.usage, JSON.stringify(r.data));
    } catch (e: any) {
      console.log("PING FAIL:", ep.endpointId, ep.model, e?.message || e);
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
