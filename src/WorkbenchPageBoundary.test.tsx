import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { WorkbenchPageBoundary } from "./WorkbenchPageBoundary";

describe("WorkbenchPageBoundary", () => {
  it("offers a page retry after an error and resets when navigating to another page", () => {
    const logsPage = { pageKey: "/logs", children: <p>日志详情</p> };
    const boundary = new WorkbenchPageBoundary(logsPage);

    boundary.state = { ...boundary.state, ...WorkbenchPageBoundary.getDerivedStateFromError() };
    expect(WorkbenchPageBoundary.getDerivedStateFromProps(logsPage, boundary.state)).toBeNull();
    const recovery = renderToStaticMarkup(<>{boundary.render()}</>);
    expect(recovery).toContain("当前页面暂时无法显示");
    expect(recovery).toContain("重试此页面");
    expect(recovery).not.toContain("日志详情");

    expect(WorkbenchPageBoundary.getDerivedStateFromProps(
      { pageKey: "/history", children: <p>批改记录</p> },
      boundary.state
    )).toEqual({ pageKey: "/history", failed: false });
  });
});
