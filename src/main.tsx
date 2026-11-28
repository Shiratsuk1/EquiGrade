import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import DesktopApp from "./DesktopApp";
import MockGradingPage from "./MockGradingPage";
import "katex/dist/katex.min.css";
import "./design-system/styles.css";
import "./styles.css";
import "./desktop.css";
import ZhixueMockPage from "./ZhixueMockPage";
import "./zhixueMock.css";
import "./formula.css";
import { AnalyticsPrintReportPage, parseAnalyticsPrintRoute } from "./analytics/AnalyticsPrintReportPage";

if (typeof document !== "undefined" && "fonts" in document) {
  void Promise.allSettled([
    document.fonts.load("400 1em KaTeX_Main"),
    document.fonts.load("400 1em KaTeX_Math"),
    document.fonts.load("400 1em KaTeX_Size1"),
    document.fonts.load("400 1em KaTeX_Size2")
  ]);
}

/**
 * Web 版（App.tsx）已随桌面工作台合并下线：批改入口统一走 Electron 桌面端。
 * 浏览器直开本服务时展示引导页，仅保留两个站点测试入口。
 * 注意：App.tsx 仍被 DesktopApp 复用其导出的报告组件（ResultDetail 等），不可删除。
 */
function DesktopOnlyNotice() {
  return <div className="desktop-only-notice">
    <div className="desktop-only-notice-card">
      <img className="desktop-only-notice-mark" src="/brand/hengzhun-wordmark-light.svg" width={154} height={36} alt="衡准 · EquiGrade" />
      <h1>请使用桌面工作台</h1>
      <p>自动批改已迁移到 <strong>衡准自动改卷工作台</strong>（Electron 桌面端）。请通过桌面端启动批改任务；本网页仅保留站点适配测试入口。</p>
      <nav>
        <a href="/zhixue-mock">智学网模拟阅卷页</a>
        <a href="/mock-grading">通用控件测试页</a>
      </nav>
    </div>
  </div>;
}

function RootRouter() {
  const [loc, setLoc] = useState(() => ({
    pathname: window.location.pathname,
    search: window.location.search
  }));

  useEffect(() => {
    const syncLocation = () => {
      setLoc({
        pathname: window.location.pathname,
        search: window.location.search
      });
    };
    window.addEventListener("popstate", syncLocation);
    return () => window.removeEventListener("popstate", syncLocation);
  }, []);

  const analyticsPrintRoute = parseAnalyticsPrintRoute(loc.pathname, loc.search);
  if (analyticsPrintRoute) {
    return (
      <AnalyticsPrintReportPage
        templateId={analyticsPrintRoute.templateId}
        mode={analyticsPrintRoute.mode}
        isHeadlessPdf={analyticsPrintRoute.isHeadlessPdf}
        autoPrint={analyticsPrintRoute.autoPrint}
      />
    );
  }

  if (loc.pathname === "/mock-grading") {
    return <MockGradingPage />;
  }
  if (loc.pathname === "/zhixue-mock") {
    return <ZhixueMockPage />;
  }

  const isElectron =
    new URLSearchParams(loc.search).get("electron") === "1" ||
    Boolean((window as Window & { electronHost?: { isElectron?: boolean } }).electronHost?.isElectron);

  return isElectron ? <DesktopApp /> : <DesktopOnlyNotice />;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <RootRouter />
  </StrictMode>
);
