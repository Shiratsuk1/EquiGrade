/**
 * 统一的老链路废弃运行时阻断守卫。
 *
 * 除 NextGen 零先验墨迹分层统一引擎 (`server/nextgenGrading/`) 外，
 * 所有旧版批改链路（稳定分阶段大题、双路小题、Responses Agent、历史直批/提取式、
 * 旧版局部复核/原生分块/分区切片）均已正式废弃，严禁做进一步改动和调用。
 */
export function assertLegacyPipelineDisabled(pipelineName: string): void {
  throw new Error(
    `[DEPRECATED] ${pipelineName} 已正式废弃，禁止做进一步改动和调用，请统一使用 NextGen 链路 (gradeWithNextGenPipeline)。`
  );
}
