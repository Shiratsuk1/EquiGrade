import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  BarChart3,
  BookOpenCheck,
  Bot,
  Compass,
  FileClock,
  Globe2,
  History,
  LayoutDashboard,
  Layers,
  Monitor,
  Moon,
  Plug,
  Search,
  Settings,
  Sun,
  X
} from "lucide-react";
import type { WindowMaterial } from "../shared/electron";
import type { resolveCommercialUiCapabilities } from "../shared/productMode";
import { GlassControl, GlassSheet, type GlassThemeMode } from "./design-system";

export interface CommandPaletteAction {
  id: string;
  group: "导航" | "外观与主题" | "材质与性能";
  label: string;
  description: string;
  keywords: string;
  icon: React.ReactNode;
  active?: boolean;
  onSelect: () => void;
}

export interface DesktopCommandPaletteProps {
  open: boolean;
  onClose: () => void;
  currentRouteId: string;
  themeMode: GlassThemeMode;
  materialMode: WindowMaterial;
  uiCapabilities: ReturnType<typeof resolveCommercialUiCapabilities>;
  onNavigate: (path: string) => void;
  onThemeChange: (mode: GlassThemeMode) => void;
  onMaterialChange: (mode: WindowMaterial) => void;
}

export function DesktopCommandPalette({
  open,
  onClose,
  currentRouteId,
  themeMode,
  materialMode,
  uiCapabilities,
  onNavigate,
  onThemeChange,
  onMaterialChange
}: DesktopCommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const actions = useMemo<CommandPaletteAction[]>(() => {
    const items: CommandPaletteAction[] = [
      {
        id: "nav-dashboard",
        group: "导航",
        label: "阅卷工作台",
        description: "打开实时阅卷与答卷复核主舞台",
        keywords: "dashboard jobs workbench 阅卷 工作台 首页",
        icon: <LayoutDashboard size={15} />,
        active: currentRouteId === "dashboard" || currentRouteId === "jobs" || currentRouteId === "job",
        onSelect: () => onNavigate("/?electron=1")
      },
      {
        id: "nav-history",
        group: "导航",
        label: "批改记录",
        description: "查看全部已批答卷、待复核筛选与统计摘要",
        keywords: "history records 批改 记录 复核 异常",
        icon: <History size={15} />,
        active: currentRouteId === "history" || currentRouteId === "record",
        onSelect: () => onNavigate("/history?electron=1")
      },
      {
        id: "nav-analytics",
        group: "导航",
        label: "学情与讲评台",
        description: "全班失分诊断、典型错例投屏与巩固变式讲义",
        keywords: "analytics 学情 讲评 错例 讲义 变式",
        icon: <BarChart3 size={15} />,
        active: currentRouteId === "analytics",
        onSelect: () => onNavigate("/analytics?electron=1")
      },
      {
        id: "nav-templates",
        group: "导航",
        label: "评分标准",
        description: "管理题目、参考答案与逐点评分细则",
        keywords: "templates rubric 评分 标准 模板 题库",
        icon: <BookOpenCheck size={15} />,
        active: currentRouteId === "templates" || currentRouteId === "template",
        onSelect: () => onNavigate("/templates?electron=1")
      },
      {
        id: "nav-models",
        group: "导航",
        label: "模型凭据与渠道调度",
        description: "管理 API 凭据并按批改阶段调度视觉与文本模型",
        keywords: "models api 凭据 模型 密钥 渠道",
        icon: <Bot size={15} />,
        active: currentRouteId === "models",
        onSelect: () => onNavigate("/models?electron=1")
      },
      {
        id: "nav-settings",
        group: "导航",
        label: "应用设置",
        description: "外观主题、字体排版、液态玻璃材质与通知偏好",
        keywords: "settings 设置 字体 外观 通知",
        icon: <Settings size={15} />,
        active: currentRouteId === "settings",
        onSelect: () => onNavigate("/settings?electron=1")
      },
      {
        id: "nav-ambient",
        group: "导航",
        label: "氛围工坊",
        description: "进入全屏精密光学计量与实时观测台",
        keywords: "ambient 氛围 工坊 仪表",
        icon: <Compass size={15} />,
        active: currentRouteId === "ambient",
        onSelect: () => onNavigate("/ambient?electron=1")
      },
      {
        id: "nav-logs",
        group: "导航",
        label: "运行日志",
        description: "查看模型调用、评分校验与本地存储流水",
        keywords: "logs 日志 诊断 调试",
        icon: <FileClock size={15} />,
        active: currentRouteId === "logs",
        onSelect: () => onNavigate("/logs?electron=1")
      }
    ];

    if (uiCapabilities.showBrowserDebugRoutes) {
      items.push({
        id: "nav-browser-debug",
        group: "导航",
        label: "浏览器诊断",
        description: "检查内嵌阅卷网页会话、导航与页面控件",
        keywords: "browser debug 浏览器 诊断",
        icon: <Globe2 size={15} />,
        active: currentRouteId === "browser-debug",
        onSelect: () => onNavigate("/debug/browser?electron=1")
      });
    }

    if (uiCapabilities.showPluginDebugRoutes) {
      items.push({
        id: "nav-plugins-debug",
        group: "导航",
        label: "插件与能力矩阵",
        description: "核查站点适配器与流水线能力握手状态",
        keywords: "plugins debug 插件 能力",
        icon: <Plug size={15} />,
        active: currentRouteId === "plugins-debug",
        onSelect: () => onNavigate("/debug/plugins?electron=1")
      });
    }

    items.push(
      {
        id: "theme-light",
        group: "外观与主题",
        label: "切换至浅色模式 · Platinum Pearl",
        description: "明亮冷铂金画布与纯净光学玻璃控制层",
        keywords: "light theme 浅色 亮色 白天 主题 platinum",
        icon: <Sun size={15} />,
        active: themeMode === "light",
        onSelect: () => onThemeChange("light")
      },
      {
        id: "theme-dark",
        group: "外观与主题",
        label: "切换至暗色模式 · Obsidian Champagne",
        description: "低眩光深石墨画布与香槟金微高光控制层",
        keywords: "dark theme 暗色 深色 夜间 主题 obsidian",
        icon: <Moon size={15} />,
        active: themeMode === "dark",
        onSelect: () => onThemeChange("dark")
      },
      {
        id: "theme-system",
        group: "外观与主题",
        label: "主题跟随系统",
        description: "自动同步 Windows 系统浅色或暗色偏好",
        keywords: "system theme 跟随 系统 自动 主题",
        icon: <Monitor size={15} />,
        active: themeMode === "system",
        onSelect: () => onThemeChange("system")
      },
      {
        id: "material-mica",
        group: "材质与性能",
        label: "材质模式：Liquid Glass / Mica（推荐）",
        description: "标准光学折射与流畅 GPU 合成控制层",
        keywords: "mica liquid glass 材质 玻璃 折射",
        icon: <Layers size={15} />,
        active: materialMode === "mica",
        onSelect: () => onMaterialChange("mica")
      },
      {
        id: "material-acrylic",
        group: "材质与性能",
        label: "材质模式：通透 Acrylic",
        description: "增强悬浮控制层的通透感与环境提亮",
        keywords: "acrylic 材质 通透 亚克力",
        icon: <Layers size={15} />,
        active: materialMode === "acrylic",
        onSelect: () => onMaterialChange("acrylic")
      },
      {
        id: "material-solid",
        group: "材质与性能",
        label: "材质模式：纯色降级（零透明）",
        description: "关闭玻璃模糊与透明，高对比不透明浮层",
        keywords: "solid reduced transparency 纯色 降级 不透明 性能",
        icon: <Layers size={15} />,
        active: materialMode === "solid",
        onSelect: () => onMaterialChange("solid")
      }
    );

    return items;
  }, [
    currentRouteId,
    themeMode,
    materialMode,
    uiCapabilities.showBrowserDebugRoutes,
    uiCapabilities.showPluginDebugRoutes,
    onNavigate,
    onThemeChange,
    onMaterialChange
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return actions;
    return actions.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        item.keywords.toLowerCase().includes(q)
    );
  }, [actions, query]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setSelectedIndex(0);
    const timer = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    setSelectedIndex((prev) => {
      if (filtered.length === 0) return 0;
      return Math.min(prev, filtered.length - 1);
    });
  }, [filtered.length]);

  const execute = (action: CommandPaletteAction) => {
    onClose();
    action.onSelect();
  };

  if (!open || typeof document === "undefined") return null;

  const portalTarget = document.querySelector(".desktop-shell") ?? document.body;

  const grouped = new Map<CommandPaletteAction["group"], Array<{ action: CommandPaletteAction; index: number }>>();
  filtered.forEach((action, index) => {
    const bucket = grouped.get(action.group) ?? [];
    bucket.push({ action, index });
    grouped.set(action.group, bucket);
  });

  return createPortal(
    <GlassSheet
      open={open}
      onClose={onClose}
      placement="center"
      scrim
      closeOnEscape
      closeOnScrimClick
      scrimClassName="desktop-command-scrim"
      className="desktop-command-palette"
      role="dialog"
      aria-modal="true"
      aria-label="快速命令与工作区切换"
      debugLabel="DesktopCommandPalette"
    >
      <div className="desktop-command-input-row">
        <Search size={16} className="desktop-command-search-icon" aria-hidden="true" />
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setSelectedIndex(0);
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              if (filtered.length > 0) {
                setSelectedIndex((prev) => (prev + 1) % filtered.length);
              }
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              if (filtered.length > 0) {
                setSelectedIndex((prev) => (prev - 1 + filtered.length) % filtered.length);
              }
            } else if (event.key === "Enter") {
              const target = filtered[selectedIndex];
              if (target) {
                event.preventDefault();
                execute(target);
              }
            }
          }}
          placeholder="搜索页面、切换浅色/暗色主题或材质模式…"
          aria-label="搜索命令"
        />
        <GlassControl
          as="button"
          size="sm"
          compact
          className="desktop-command-close"
          aria-label="关闭命令面板"
          onClick={onClose}
        >
          <X size={14} />
        </GlassControl>
      </div>

      <div className="desktop-command-list" role="listbox" aria-label="可用命令列表">
        {filtered.length === 0 ? (
          <div className="desktop-command-empty">未找到匹配「{query}」的页面或设置</div>
        ) : (
          Array.from(grouped.entries()).map(([groupName, entries]) => (
            <div key={groupName} className="desktop-command-group">
              <div className="desktop-command-group-title">{groupName}</div>
              {entries.map(({ action, index }) => (
                <GlassControl
                  key={action.id}
                  as="button"
                  role="option"
                  aria-selected={index === selectedIndex}
                  active={index === selectedIndex}
                  tone={action.active ? "accent" : "default"}
                  className="desktop-command-item"
                  onMouseEnter={() => setSelectedIndex(index)}
                  onClick={() => execute(action)}
                >
                  <span className="desktop-command-item-icon">{action.icon}</span>
                  <span className="desktop-command-item-copy">
                    <strong>{action.label}</strong>
                    <small>{action.description}</small>
                  </span>
                  {action.active && <em className="desktop-command-current">当前</em>}
                </GlassControl>
              ))}
            </div>
          ))
        )}
      </div>

      <footer className="desktop-command-footer">
        <span><kbd>↑</kbd><kbd>↓</kbd> 选择</span>
        <span><kbd>Enter</kbd> 执行</span>
        <span><kbd>Esc</kbd> 关闭</span>
      </footer>
    </GlassSheet>,
    portalTarget
  );
}
