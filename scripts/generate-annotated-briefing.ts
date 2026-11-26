import { requireModelConfig } from "../server/configStore.js";
import { FIRST_ANNOTATION_TEMPLATE } from "../server/historyAnnotations.js";
import { generateCohortAnalyticsL2 } from "../server/learningAnalytics.js";
import {
  beginOperation, completeOperation, failOperation, flushPersistedLogs, forceStopOperation, releaseOperationModelCalls
} from "../server/systemLog.js";

const args = process.argv.slice(2);
const templateId = args.find((arg) => !arg.startsWith("--")) ?? FIRST_ANNOTATION_TEMPLATE;
const step = "cohort_learning_analytics";
const operationId = beginOperation("grading", "回填历史答卷并生成班级讲评", step, { templateId });
const cancel = () => { forceStopOperation(operationId); };
process.once("SIGINT", cancel);
process.once("SIGTERM", cancel);

try {
  const payload = await generateCohortAnalyticsL2({
    templateId,
    operationId,
    config: await requireModelConfig(),
    includeHistoryAnnotations: true,
    authorizedPaidRetry: args.includes("--retry-paid-request")
  });
  completeOperation(operationId, "grading", step, "已生成班级讲评", { templateId, sampleCount: payload.l1.sampleCount });
  console.log(JSON.stringify({ templateId, sampleCount: payload.l1.sampleCount, model: payload.l2?.modelName, generatedAt: payload.l2?.generatedAt }));
} catch (error) {
  failOperation(operationId, "grading", step, error);
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  releaseOperationModelCalls(operationId);
  await flushPersistedLogs();
}
