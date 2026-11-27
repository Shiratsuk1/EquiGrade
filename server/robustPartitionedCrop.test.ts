import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { robustPartitionedCrop } from "./robustPartitionedCrop.js";

describe.skip("[DEPRECATED] robustPartitionedCrop (严格区间隔离与自适应切片算法)", () => {
  const historyIndexPath = ".data/history.json";
  const db = fs.existsSync(historyIndexPath)
    ? (() => {
        try {
          return JSON.parse(fs.readFileSync(historyIndexPath, "utf8"));
        } catch {
          return { templates: [] };
        }
      })()
    : { templates: [] };
  const templates: any[] = Array.isArray(db?.templates) ? db.templates : [];
  const t13 = templates.find((item: any) => item.id === "fa8f8055-aec7-4ec7-956e-9bb2be632cf8");
  const t12 = templates.find((item: any) => item.id === "6e4e5525-1da2-4e42-a7d4-1aea3828b86b");

  function loadTemplateRecords(templateId: string, inlineRecords?: any[]): any[] {
    if (Array.isArray(inlineRecords) && inlineRecords.length > 0) return inlineRecords;
    const shardPath = path.join(".data/history-records", `${templateId}.json`);
    if (fs.existsSync(shardPath)) {
      try {
        const shard = JSON.parse(fs.readFileSync(shardPath, "utf8"));
        return Array.isArray(shard.records) ? shard.records : [];
      } catch {
        return [];
      }
    }
    return [];
  }

  const t13Records = loadTemplateRecords(t13?.id ?? "fa8f8055-aec7-4ec7-956e-9bb2be632cf8", t13?.records);
  const t12Records = loadTemplateRecords(t12?.id ?? "6e4e5525-1da2-4e42-a7d4-1aea3828b86b", t12?.records);
  const q12BlankRecord = t12Records.find((r: any) => r.result?.studentId?.includes("1c6b8b64")) ?? t12Records[1];
  const q13BlankRecord = t13Records.find((r: any) => r.result?.studentId?.includes("b30ee88c"));
  const q13LatestRecord = t13Records[t13Records.length - 1];
  const hasQ12Fixture = Boolean(t12 && q12BlankRecord?.answerImage?.diskName && fs.existsSync(path.join(".data/history-assets", t12.id, q12BlankRecord.answerImage.diskName)));
  const hasQ13BlankFixture = Boolean(t13 && q13BlankRecord?.answerImage?.diskName && fs.existsSync(path.join(".data/history-assets", t13.id, q13BlankRecord.answerImage.diskName)));
  const hasQ13LatestFixture = Boolean(t13 && q13LatestRecord?.answerImage?.diskName && fs.existsSync(path.join(".data/history-assets", t13.id, q13LatestRecord.answerImage.diskName)));

  const q13Blanks = [
    { subquestionId: "1", title: "(1) 选择题", coordinate: [116, 25, 292, 115] as [number, number, number, number] },
    { subquestionId: "2_1", title: "(2)第1空：F-l作图", coordinate: [80, 145, 310, 615] as [number, number, number, number] },
    { subquestionId: "2_2", title: "(2)第2空：劲度系数k", coordinate: [34, 712, 211, 786] as [number, number, number, number] },
    { subquestionId: "2_3", title: "(2)第3空：弹簧原长l_0", coordinate: [250, 712, 427, 786] as [number, number, number, number] },
    { subquestionId: "3", title: "(3) 选择题", coordinate: [38, 800, 206, 898] as [number, number, number, number] }
  ];

  const q12Blanks = [
    { subquestionId: "sub_1", title: "第(1)空 选项", coordinate: [137, 220, 326, 670] as [number, number, number, number] },
    { subquestionId: "sub_2_1", title: "第(2)空 第1小问", coordinate: [365, 180, 550, 670] as [number, number, number, number] },
    { subquestionId: "sub_2_2", title: "第(2)空 第2小问", coordinate: [574, 180, 885, 670] as [number, number, number, number] }
  ];

  it.skipIf(!hasQ12Fixture)("【关键防御 1】：旧题留白未作答第 3 空绝对禁止借调第 2 空笔迹（错配率必须为 0）", async () => {
    // 动态定位第 3 空留白未作答但第 2 空有作答的典型答卷 (zhixue:1c6b8b64)
    const rBlank = q12BlankRecord;
    expect(rBlank).toBeDefined();

    const imgPath = path.join(".data/history-assets", t12.id, rBlank.answerImage.diskName);
    const imgBuf = fs.readFileSync(imgPath);

    const res = await robustPartitionedCrop(imgBuf, q12Blanks);
    // 第 1 空与第 2 空有字
    expect(res["sub_1"].isBlank).toBe(false);
    expect(res["sub_2_1"].isBlank).toBe(false);

    // 第 3 空留白未作答，必须判定为 isBlank: true，且墨迹精确为 0
    expect(res["sub_2_2"].isBlank).toBe(true);
    expect(res["sub_2_2"].totalSlotInk).toBe(0);

    // 切片左边界必须位于自身专属槽位之内，绝不可跑到第 2 空的左侧
    expect(res["sub_2_2"].left).toBeGreaterThanOrEqual(res["sub_2_1"].slotRight);
  });

  it.skipIf(!hasQ13BlankFixture)("【关键防御 2】：新题 Q13 考生留白未作答原长 l_0 绝对判空且不借调左侧 k 答案", async () => {
    // 动态定位考生 zhixue:b30ee88c (该卷 2_3 留白未作答)
    const rBlank = q13BlankRecord;
    expect(rBlank).toBeDefined();

    const imgPath = path.join(".data/history-assets", t13.id, rBlank.answerImage.diskName);
    const imgBuf = fs.readFileSync(imgPath);

    const res = await robustPartitionedCrop(imgBuf, q13Blanks);
    // 劲度系数 k 有作答
    expect(res["2_2"].isBlank).toBe(false);
    expect(res["2_2"].totalSlotInk).toBeGreaterThan(50);

    // 弹簧原长 l_0 留白，必须判定为 isBlank: true，且墨迹精确为 0
    expect(res["2_3"].isBlank).toBe(true);
    expect(res["2_3"].totalSlotInk).toBe(0);

    // 绝不侵入左侧 k 的墨迹
    expect(res["2_3"].left).toBeGreaterThanOrEqual(res["2_2"].slotRight);
  });

  it.skipIf(!hasQ13LatestFixture)("【关键防御 3】：新题多行排布的垂直行间波谷分割，上下行墨迹相互侵入为 0", async () => {
    // 针对 Q13 最新第 73 份答卷
    const r73 = q13LatestRecord;
    const imgPath = path.join(".data/history-assets", t13.id, r73.answerImage.diskName);
    const imgBuf = fs.readFileSync(imgPath);

    const res = await robustPartitionedCrop(imgBuf, q13Blanks);

    // (2)第2空 k值 与 (2)第3空 l_0 同在一行
    const kBox = res["2_2"];
    const l0Box = res["2_3"];
    const sub3Box = res["3"];
    const graphBox = res["2_1"];

    // 1. kBox 与 l0Box 的垂直范围应严格一致（同属于下部并排文本行）
    expect(kBox.top).toBe(l0Box.top);
    expect(kBox.height).toBe(l0Box.height);

    // 2. kBox 下边缘严格位于 sub3Box 上边缘之上或重合分水岭，绝不相互侵入交叉！
    const kBottom = kBox.top + kBox.height;
    expect(kBottom).toBeLessThanOrEqual(sub3Box.top + 2); // 允许在像素舍入边缘容差 2px 内

    // 3. graphBox（作图区）下边缘严格位于 kBox 上边缘之上，绝不切入 kBox 的数字！
    const graphBottom = graphBox.top + graphBox.height;
    expect(graphBottom).toBeLessThanOrEqual(kBox.top + 2);
  });

  it.skipIf(!hasQ13LatestFixture)("【关键防御 4】：高分辨率与缩放等比例自适应，不写死绝对像素", async () => {
    const r73 = q13LatestRecord;
    const imgPath = path.join(".data/history-assets", t13.id, r73.answerImage.diskName);
    const origBuf = fs.readFileSync(imgPath);
    const origMeta = await sharp(origBuf).metadata();

    // 缩放到 1.5 倍尺寸
    const scaledWidth = Math.round((origMeta.width ?? 942) * 1.5);
    const scaledHeight = Math.round((origMeta.height ?? 461) * 1.5);
    const scaledBuf = await sharp(origBuf).resize(scaledWidth, scaledHeight).toBuffer();

    const origRes = await robustPartitionedCrop(origBuf, q13Blanks);
    const scaledRes = await robustPartitionedCrop(scaledBuf, q13Blanks);

    // 相对比例 (left / width) 在原图与 1.5 倍缩放图之间应高度一致 (相对误差 < 3%)
    const origKRatio = origRes["2_2"].left / (origMeta.width ?? 942);
    const scaledKRatio = scaledRes["2_2"].left / scaledWidth;
    expect(Math.abs(origKRatio - scaledKRatio)).toBeLessThan(0.04);
  });

  it("【关键防御 6】：空 Buffer 与空配置数组快速短路返回空对象，且合成并排槽位留白绝不借调邻空墨迹", async () => {
    expect(await robustPartitionedCrop(Buffer.alloc(0), q12Blanks)).toEqual({});
    const blankRowBuf = await sharp({
      create: { width: 600, height: 120, channels: 3, background: { r: 255, g: 255, b: 255 } }
    })
      .composite([{
        input: Buffer.from(`<svg width="600" height="120"><line x1="80" y1="35" x2="150" y2="85" stroke="black" stroke-width="8"/></svg>`)
      }])
      .png()
      .toBuffer();

    expect(await robustPartitionedCrop(blankRowBuf, [])).toEqual({});

    const res = await robustPartitionedCrop(blankRowBuf, [
      { subquestionId: "left_filled", title: "左空有字", coordinate: [100, 200, 320, 800] },
      { subquestionId: "right_blank", title: "右空留白", coordinate: [550, 200, 850, 800] }
    ]);
    expect(res["left_filled"].isBlank).toBe(false);
    expect(res["left_filled"].totalSlotInk).toBeGreaterThan(20);
    expect(res["right_blank"].isBlank).toBe(true);
    expect(res["right_blank"].totalSlotInk).toBe(0);
    expect(res["right_blank"].left).toBeGreaterThanOrEqual(res["left_filled"].slotRight);
  });

  it("【关键防御 5】：支持单通道灰度图与 RGBA 透明图，且重叠/贴边界坐标绝不抛出 RangeError 或越界", async () => {
    const greyBuf = await sharp({
      create: { width: 400, height: 120, channels: 3, background: { r: 250, g: 250, b: 250 } }
    })
      .composite([{
        input: Buffer.from(`<svg width="400" height="120"><line x1="60" y1="40" x2="110" y2="80" stroke="black" stroke-width="6"/></svg>`)
      }])
      .greyscale()
      .png()
      .toBuffer();

    const rgbaBuf = await sharp({
      create: { width: 400, height: 120, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 0 } }
    })
      .png()
      .toBuffer();

    const overlappingBlanks = [
      { subquestionId: "a", title: "A", coordinate: [100, 100, 700, 900] as [number, number, number, number] },
      { subquestionId: "b", title: "B", coordinate: [300, 100, 998, 900] as [number, number, number, number] },
      { subquestionId: "c", title: "C", coordinate: [995, 950, 1000, 1000] as [number, number, number, number] }
    ];

    for (const buf of [greyBuf, rgbaBuf]) {
      const res = await robustPartitionedCrop(buf, overlappingBlanks);
      expect(Object.keys(res)).toHaveLength(3);
      for (const box of Object.values(res)) {
        expect(box.left).toBeGreaterThanOrEqual(0);
        expect(box.left).toBeLessThan(400);
        expect(box.width).toBeGreaterThanOrEqual(1);
        expect(box.left + box.width).toBeLessThanOrEqual(400);
        expect(box.top).toBeGreaterThanOrEqual(0);
        expect(box.top).toBeLessThan(120);
        expect(box.height).toBeGreaterThanOrEqual(1);
        expect(box.top + box.height).toBeLessThanOrEqual(120);
        expect(Number.isFinite(box.totalSlotInk)).toBe(true);
      }
    }

    const greyRes = await robustPartitionedCrop(greyBuf, [
      { subquestionId: "ink", title: "有字空", coordinate: [100, 200, 350, 800] }
    ]);
    expect(greyRes["ink"].isBlank).toBe(false);
    expect(greyRes["ink"].totalSlotInk).toBeGreaterThan(20);
  });
});
