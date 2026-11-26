import { Component, type ErrorInfo, type ReactNode } from "react";
import { AlertTriangle, RotateCcw } from "lucide-react";

interface Props {
  pageKey: string;
  children: ReactNode;
}

interface State {
  pageKey: string;
  failed: boolean;
}

export class WorkbenchPageBoundary extends Component<Props, State> {
  state: State = { pageKey: this.props.pageKey, failed: false };

  static getDerivedStateFromProps({ pageKey }: Props, state: State): State | null {
    return pageKey === state.pageKey ? null : { pageKey, failed: false };
  }

  static getDerivedStateFromError(): Partial<State> {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("工作台页面显示失败", error, info.componentStack);
  }

  render() {
    if (!this.state.failed) return this.props.children;

    return (
      <div className="desktop-page-body">
        <section className="desktop-section desktop-page-recovery" aria-label="页面恢复">
          <AlertTriangle size={20} aria-hidden="true" />
          <h2 role="alert">当前页面暂时无法显示</h2>
          <p>可以重试此页面，也可以从上方导航切换到其他页面。</p>
          <button className="desktop-secondary-action" type="button" onClick={() => this.setState({ failed: false })}>
            <RotateCcw size={14} aria-hidden="true" />重试此页面
          </button>
        </section>
      </div>
    );
  }
}
