import type { AdapterManifest } from "./types.js";

export const MOCK_ADAPTER_MANIFEST: AdapterManifest = {
  id: "mock-grading",
  name: "内置复杂阅卷测试站",
  version: "1.0.0",
  description: "适配项目内置的一题一页阅卷测试站点。",
  matchPatterns: ["http://localhost:*/mock-grading*", "http://127.0.0.1:*/mock-grading*"]
};

export const ZHIXUE_ADAPTER_MANIFEST: AdapterManifest = {
  id: "zhixue-grading",
  name: "智学网阅卷适配器",
  version: "1.0.0",
  description: "当前唯一正式支持平台：适配智学网个人阅卷页的答卷图像、总分写入、可选“优”标记、提交校验与自动下一份流程。",
  matchPatterns: ["https://www.zhixue.com/*", "https://zhixue.com/*", "https://*.zhixue.com/*"]
};

export const RUIYA_ADAPTER_MANIFEST: AdapterManifest = {
  id: "ruiya-grading",
  name: "睿芽考试服务云适配器（未完成正式适配）",
  version: "1.0.0",
  description: "历史实验预留代码，未经真实睿芽云环境验收，当前不作为正式支持平台。",
  matchPatterns: ["https://ruiya.onlyets.com/mark/v*/view/*"]
};

export const GENERIC_ADAPTER_MANIFEST: AdapterManifest = {
  id: "generic-data-attributes",
  name: "通用阅卷网页适配器",
  version: "1.0.0",
  description: "通过稳定的 data-grading-* 属性接入一题一页阅卷网页。",
  matchPatterns: ["http://*/*", "https://*/*"]
};
