# 衡准 · 实时批改工作台升级预览

基于您提供的答卷实际运行场景（第 12 题学生写出 `(1) 3.80`、`(2) C`、`(3) 甲`，判定为 4/6 分），我们设计了**“上一题精简结论常驻卡片”**与**“批改记录实时同步”**的完整交互界面效果。

---

## 效果画面总览

### 1. 高保真渲染效果图

![实时批改工作台与上一题结论预览](C:/Users/Yumemizuki/.gemini/antigravity/brain/73f74657-65d4-4fe3-b311-2e7eac2a8c73/live_grading_preview_1791617058072.jpg)

<p align="center" style="font-size: 13px; color: #64748b;">
  若本地安全策略阻断了绝对路径图片预览，下方提供了基于真实 CSS 的 1:1 原生向量化效果组件：
</p>

### 2. 核心组件原生 1:1 向量级交互预览

<div style="background: #ffffff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 20px; box-shadow: 0 4px 16px rgba(0,0,0,0.04); font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'PingFang SC', sans-serif;">
  <!-- 标题栏 -->
  <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 16px; border-bottom: 1px solid #f1f5f9; padding-bottom: 10px;">
    <div style="display: flex; align-items: center; gap: 8px;">
      <span style="display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: #10b981; box-shadow: 0 0 0 3px rgba(16,185,129,0.2);"></span>
      <strong style="font-size: 15px; color: #1e293b;">⚡ 实时任务消息</strong>
      <span style="font-size: 12px; background: #f0fdf4; color: #15803d; border: 1px solid #bbf7d0; padding: 1px 8px; border-radius: 9999px;">流水线运行中</span>
    </div>
    <a style="font-size: 13px; color: #0284c7; text-decoration: none; cursor: pointer;">查看完整日志 →</a>
  </div>

  <!-- 双分区核心内容 -->
  <div style="display: grid; grid-template-columns: 1.3fr 1fr; gap: 16px;">
    <!-- 左侧：上一份批改结论常驻卡片 -->
    <div style="background: linear-gradient(135deg, #f8fafc 0%, #f1f5f9 100%); border: 1px solid #cbd5e1; border-radius: 10px; padding: 16px; position: relative;">
      <div style="display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 12px;">
        <div>
          <span style="font-size: 11px; text-transform: uppercase; letter-spacing: 0.5px; color: #64748b; font-weight: 600;">上一份批改结论</span>
          <div style="font-size: 14px; font-weight: 700; color: #0f172a; margin-top: 2px;">答卷编号: zhixue:4c82a78d</div>
        </div>
        <div style="text-align: right;">
          <div style="background: #e0f2fe; color: #0369a1; border: 1px solid #bae6fd; font-size: 18px; font-weight: 800; padding: 2px 12px; border-radius: 8px; display: inline-block;">
            4 <span style="font-size: 12px; font-weight: 500; color: #0284c7;">/ 6 分</span>
          </div>
        </div>
      </div>

      <!-- 逐小问作答对比胶囊列表 -->
      <div style="display: flex; flex-direction: column; gap: 8px; margin-bottom: 12px;">
        <!-- 第(1)空 -->
        <div style="display: flex; align-items: center; justify-content: space-between; background: #ffffff; border: 1px solid #d1fae5; padding: 6px 12px; border-radius: 6px;">
          <div style="display: flex; align-items: center; gap: 6px;">
            <span style="color: #059669; font-weight: 700;">✓</span>
            <span style="font-size: 13px; color: #334155; font-weight: 600;">(1) 3.80</span>
          </div>
          <span style="font-size: 12px; background: #ecfdf5; color: #047857; font-weight: 600; padding: 1px 6px; border-radius: 4px;">满分 (+2分)</span>
        </div>
        <!-- 第(2)空 -->
        <div style="display: flex; align-items: center; justify-content: space-between; background: #ffffff; border: 1px solid #fecdd3; padding: 6px 12px; border-radius: 6px;">
          <div style="display: flex; align-items: center; gap: 6px;">
            <span style="color: #e11d48; font-weight: 700;">✗</span>
            <span style="font-size: 13px; color: #334155; font-weight: 600;">(2) C</span>
            <span style="font-size: 12px; color: #e11d48; background: #fff1f2; padding: 1px 6px; border-radius: 4px; border: 1px solid #ffe4e6;">参考答案: A</span>
          </div>
          <span style="font-size: 12px; background: #fff1f2; color: #be123c; font-weight: 600; padding: 1px 6px; border-radius: 4px;">未得分 (0/2分)</span>
        </div>
        <!-- 第(3)空 -->
        <div style="display: flex; align-items: center; justify-content: space-between; background: #ffffff; border: 1px solid #d1fae5; padding: 6px 12px; border-radius: 6px;">
          <div style="display: flex; align-items: center; gap: 6px;">
            <span style="color: #059669; font-weight: 700;">✓</span>
            <span style="font-size: 13px; color: #334155; font-weight: 600;">(3) 甲</span>
          </div>
          <span style="font-size: 12px; background: #ecfdf5; color: #047857; font-weight: 600; padding: 1px 6px; border-radius: 4px;">满分 (+2分)</span>
        </div>
      </div>

      <!-- 底部卡片动作 -->
      <div style="display: flex; justify-content: space-between; align-items: center; font-size: 12px; color: #64748b;">
        <span>完成时间: 15:17:26 · 全程全自动判定</span>
        <a style="color: #0284c7; font-weight: 600; text-decoration: none; cursor: pointer;">查看试卷与切片详情 →</a>
      </div>
    </div>

    <!-- 右侧：当前流水线动态事件流 -->
    <div style="display: flex; flex-direction: column; gap: 10px; justify-content: center;">
      <!-- 事件 1 -->
      <div style="display: flex; align-items: center; gap: 10px; background: #f8fafc; border: 1px solid #e2e8f0; padding: 10px 14px; border-radius: 8px;">
        <span style="display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: #3b82f6; box-shadow: 0 0 0 2px rgba(59,130,246,0.2);"></span>
        <div style="flex: 1;">
          <div style="font-size: 13px; font-weight: 600; color: #1e293b;">教师模型正在直接查看学生答卷图片</div>
          <div style="font-size: 11px; color: #64748b;">模型批改 · 当前份进行中</div>
        </div>
        <time style="font-size: 12px; color: #94a3b8; font-family: monospace;">15:17:26</time>
      </div>

      <!-- 事件 2 -->
      <div style="display: flex; align-items: center; gap: 10px; background: #f8fafc; border: 1px solid #e2e8f0; padding: 10px 14px; border-radius: 8px;">
        <span style="display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: #10b981;"></span>
        <div style="flex: 1;">
          <div style="font-size: 13px; font-weight: 600; color: #1e293b;">已提取答卷 zhixue:4c82a78d</div>
          <div style="font-size: 11px; color: #64748b;">读取答卷 · 高清原图就绪</div>
        </div>
        <time style="font-size: 12px; color: #94a3b8; font-family: monospace;">15:17:26</time>
      </div>

      <!-- 事件 3 -->
      <div style="display: flex; align-items: center; gap: 10px; background: #f8fafc; border: 1px solid #e2e8f0; padding: 10px 14px; border-radius: 8px;">
        <span style="display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: #cbd5e1;"></span>
        <div style="flex: 1;">
          <div style="font-size: 13px; font-weight: 600; color: #1e293b;">站点控件检查通过</div>
          <div style="font-size: 11px; color: #64748b;">智学网适配器 · 已就绪</div>
        </div>
        <time style="font-size: 12px; color: #94a3b8; font-family: monospace;">15:17:26</time>
      </div>
    </div>
  </div>
</div>

---

## 核心设计区域详解

### 1. 顶部：上一份批改结论常驻卡片（Hero Card）

在工作台顶部的原“实时任务消息”区域左侧，开辟专属的**上一题精简结论卡片**。卡片在下一份答卷处于读取、识别、写分的整个过程中**持续保留**，直到下一份提交完成后平滑切换。

- **答卷身份与总分徽标**：
  - 答卷编号：`上一份批改结论 (zhixue:4c82a78d)`
  - 得分卡片：醒目的 **4 / 6 分**（满分绿标 / 扣分蓝标 / 待复核琥珀标）
- **逐小问作答与正误对比胶囊**：
  - `(1) 3.80` 🟢 **[满分 2/2]**（学生作答 3.80，保留 2 位小数，完全匹配）
  - `(2) C` 🔴 **[0/2 · 参考: A]**（一眼看出学生误选了 C，标准答案为 A）
  - `(3) 甲` 🟢 **[满分 2/2]**（汉字“甲”识别正确，满分）
- **一键追溯动作**：
  - 卡片下方附带 `[查看详情 →]`，点击可直接打开该份记录的完整原图、各空高清切片及微观笔迹动力学推理日志。

---

### 2. 右侧：实时流水线事件流（Live Feed）

右侧保持精炼的纵向实时事件日志，反映当前正在发生的流水线动作：
- 🟢 `教师模型正在直接查看学生答卷图片` (15:17:26 · 模型批改)
- 🔵 `已提取答卷 zhixue:4c82a78d` (15:17:26 · 读取答卷)
- ⚪ `站点控件检查通过` (15:17:26 · 已就绪)

---

### 3. 左侧导航：批改记录“实时同步中”动态指示

- 左侧导航栏的 **“批改记录”** 项增加动态呼吸灯状态标签：`🟢 实时同步中`
- 每当一份新答卷提交入库，记录列表自动增量插入头部，历史统计卡片实时累加，无需手动按 F5 或重新进入页面。

---

## 交互设计与状态机

```mermaid
stateDiagram-v2
    [*] --> GradingCurrent: 批改当前答卷 (zhixue:5a11...)
    state "顶部消息栏状态" as Bar {
        LeftCard: 上一份结论常驻展示 (zhixue:4c82... 4/6分)
        RightFeed: 实时动作滚动 (读取 -> 模型批改 -> 写分 -> 提交)
    }
    GradingCurrent --> Submitted: 提交并回读验证成功
    Submitted --> UpdateHeroCard: 触发 page_completed
    UpdateHeroCard --> PrependHistory: 历史记录列表实时插入新项
    PrependHistory --> NextAnswer: 切换为下一份上一题结论，进入新循环
```
