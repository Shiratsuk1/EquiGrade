import { describe, expect, it } from "vitest";
import {
  composeCanonicalRubricTitle,
  deriveFallbackTopicSummary,
  extractQuestionNumberFromBodyText,
  isCanonicalRubricTitle,
  isDegenerateTopicSummary,
  normalizeUserEditedRubricTitle,
  resolveRubricQuestionNumber,
  sanitizeRubricTopicSummary
} from "./rubricTitle.js";

describe("rubricTitle canonical naming (题号.题目考察内容的简要总结)", () => {
  it("synthesizes exact '题号.简要总结' and strips boilerplate prefixes like '高三物理解答题：'", () => {
    const title = composeCanonicalRubricTitle({
      rawTitle: "高三物理解答题：悬绳摆动、传送带传动与平抛落圆弧综合问题",
      recognizedQuestionText: "三、解答题（28分）\n11. 如图所示，长度 $L=6\\mathrm{m}$ 的水平传送带 $BC$ 顺时针匀速转动..."
    });
    expect(title).toBe("11.悬绳摆动、传送带传动与平抛落圆弧综合问题");
    expect(isCanonicalRubricTitle(title)).toBe(true);
  });

  it("recovers printed question numbers (including full-width dot) when model title omitted them", () => {
    expect(composeCanonicalRubricTitle({
      rawTitle: "探究弹簧弹力与形变量的关系实验题",
      recognizedQuestionText: "13.（5分）某同学做“探究弹簧弹力与形变量的关系”的实验时，设计了如图甲所示的实验装置。"
    })).toBe("13.探究弹簧弹力与形变量的关系实验题");

    expect(composeCanonicalRubricTitle({
      rawTitle: "圆弧槽、滑块运动与弹性碰撞",
      recognizedQuestionText: "16．（16分）如图，半径为$R$的光滑圆弧槽A静止于水平地面上..."
    })).toBe("16.圆弧槽、滑块运动与弹性碰撞");

    expect(composeCanonicalRubricTitle({
      rawTitle: "钍基熔盐堆核反应与半衰期计算",
      recognizedQuestionText: "9.（4分）2025年4月，我国甘肃省武威市的钍基熔盐实验堆实现连续稳定运行..."
    })).toBe("9.钍基熔盐堆核反应与半衰期计算");
  });

  it("rejects degenerate generic titles and prompt echoes, synthesizing real physics summary from subquestions/stem", () => {
    expect(isDegenerateTopicSummary("高一物理试题")).toBe(true);
    expect(isDegenerateTopicSummary("第11题")).toBe(true);
    expect(isDegenerateTopicSummary("高中物理题目与参考评分标准原子化规则")).toBe(true);
    expect(isDegenerateTopicSummary("略")).toBe(true);
    expect(isDegenerateTopicSummary("两分一空")).toBe(true);

    // Case: model echoed prompt or returned "高一物理试题", recover from subquestion physics labels
    expect(composeCanonicalRubricTitle({
      rawTitle: "高一物理试题",
      recognizedQuestionText: "15.（10分）如图1所示，竖直面内的固定光滑圆弧轨道BC与水平面相切于B点...",
      questionType: "large",
      totalScore: 10,
      subquestions: [
        { id: "1", title: "(1)", finalAnswers: [{ label: "滑块在B点的速度大小", expression: "v_B" }] },
        { id: "2", title: "(2)", finalAnswers: [{ label: "滑块在圆弧轨道B点所受的支持力大小", expression: "F_N" }] }
      ]
    })).toBe("15.滑块在B点的速度、滑块在圆弧轨道B点所受的支持力综合计算");

    expect(composeCanonicalRubricTitle({
      rawTitle: "高中物理题目与参考评分标准原子化规则",
      recognizedQuestionText: "16．（16分）如图，半径为R的光滑圆弧槽A静止于水平地面上...",
      subquestions: [
        { id: "1", title: "（1）滑块C对固定圆弧槽的压力" },
        { id: "2", title: "（2）圆弧槽不固定时A、C的速度" },
        { id: "3", title: "（3）B、C碰撞后的动摩擦因数" }
      ]
    })).toBe("16.滑块C对固定圆弧槽的压力、圆弧槽不固定时A、C的速度、B、C碰撞后的动摩擦因数综合计算");
  });

  it("prevents bare '第11题' collisions when only a narrow answer strip was uploaded without stem", () => {
    const sixPointBlank = composeCanonicalRubricTitle({
      rawTitle: "第11题",
      questionText: "两分一空",
      recognizedQuestionText: "两分一空",
      questionType: "small",
      totalScore: 6,
      subquestionHints: ["11-1", "11-2", "11-3"],
      subquestions: [
        { id: "11-1", title: "第11题 第1空", finalAnswers: [{ label: "第1空", expression: "2:1" }] },
        { id: "11-2", title: "第11题 第2空", finalAnswers: [{ label: "第2空", expression: "6" }] },
        { id: "11-3", title: "第11题 第3空", finalAnswers: [{ label: "第3空", expression: "18" }] }
      ]
    });
    expect(sixPointBlank).toBe("11.填空小题（共3空·6分）");
    expect(isCanonicalRubricTitle(sixPointBlank)).toBe(true);
  });

  it("prioritizes explicit hint > material printed number > webpage questionLabel fallback", () => {
    // Cropped image has no number, fallback to Zhixue webpage label "第11题"
    expect(resolveRubricQuestionNumber({
      recognizedQuestionText: "用金属铷为阴极的光电管观测光电效应现象...",
      pageQuestionLabel: "第11题"
    })).toBe(11);

    // Uploaded image clearly prints "13.", must NOT be overwritten by stale browser tab "第11题"
    expect(resolveRubricQuestionNumber({
      recognizedQuestionText: "13.（5分）某同学做探究实验...",
      pageQuestionLabel: "第11题"
    })).toBe(13);

    // Teacher explicitly typed "14" in hint input -> overrides everything
    expect(resolveRubricQuestionNumber({
      explicitQuestionNumber: "14",
      recognizedQuestionText: "13.（5分）某同学做探究实验...",
      pageQuestionLabel: "第11题"
    })).toBe(14);
  });

  it("does not mistake Chinese section headers or sequential rubric step lists for question numbers", () => {
    expect(extractQuestionNumberFromBodyText("三、解答题（28分）\n如图所示，小物块滑上传送带...")).toBeUndefined();
    expect(extractQuestionNumberFromBodyText("1. 列出动能定理得 2 分\n2. 联立求得速度得 2 分", { isReferenceText: true })).toBeUndefined();
    expect(extractQuestionNumberFromBodyText("11. (1)14N  (2)48J", { isReferenceText: true })).toBe(11);
  });

  it("strips inline LaTeX commands from plain-text titles and normalizes user-edited titles", () => {
    expect(sanitizeRubricTopicSummary("第10题：一定质量理想气体 $\\mathrm{p-V}$ 循环分析。")).toBe("一定质量理想气体 p-V 循环分析");
    expect(sanitizeRubricTopicSummary("求 $\\frac{1}{2}mv^2$ 与 $\\sqrt{2gR}$ 关系")).toBe("求 1/2mv^2与√2gR 关系");
    expect(sanitizeRubricTopicSummary("求 $\\frac{v_0+v_1}{2}$ 与 $\\sqrt{R^2+h^2}$ 表达式")).toBe("求 (v_0+v_1)/2与√(R^2+h^2) 表达式");
    expect(normalizeUserEditedRubricTitle("11．高三物理解答题：悬绳摆动与传送带综合问题")).toBe("11.悬绳摆动与传送带综合问题");
    expect(deriveFallbackTopicSummary({
      recognizedQuestionText: "某同学做“测定电源的电动势和内阻”实验"
    })).toBe("测定电源的电动势和内阻实验");
  });

  it("excludes decimals, physical units, calendar/class quantifiers, and 2_1 subquestion prefixes while handling mixed [id, title] hints", () => {
    expect(extractQuestionNumberFromBodyText("3.14 rad/s 为角速度")).toBeUndefined();
    expect(extractQuestionNumberFromBodyText("10 m/s 的初速度沿斜面滑下")).toBeUndefined();
    expect(extractQuestionNumberFromBodyText("10 月 12 日高三联考物理")).toBeUndefined();
    expect(extractQuestionNumberFromBodyText("3 班物理周测")).toBeUndefined();
    expect(extractQuestionNumberFromBodyText("2026 届物理模拟卷")).toBeUndefined();

    // Mixed [id, title] list with real question prefix 11 -> extracts 11
    expect(resolveRubricQuestionNumber({
      subquestionHints: ["11-1", "(1) B点速度", "11-2", "(2) 支持力大小"]
    })).toBe(11);

    // Subquestion blank IDs 2_1 / 2_2 must NEVER be misread as Question #2
    expect(resolveRubricQuestionNumber({
      subquestionHints: ["2_1", "(2)第1空", "2_2", "(2)第2空"]
    })).toBeUndefined();
    expect(resolveRubricQuestionNumber({
      subquestionHints: ["2_1", "2_2"]
    })).toBeUndefined();
  });
});
