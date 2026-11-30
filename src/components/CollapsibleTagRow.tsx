"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";

/**
 * 可折叠标签行（两排折叠，按实际排数测量）：
 * - 标签超过 2 排时折叠：只保留前两排，第二排末尾显示紫色「更多 ∨」按钮
 * - 点击「更多」展开全部（按钮变「收起 ∧」），再点收起
 * - 排数由 DOM 实测（每个标签的 offsetTop 分组），任何屏宽 / 字号下都精确为两排
 * - 窗口尺寸变化时自动重新测量
 */
export default function CollapsibleTagRow({
  tags,
  onSelect,
  chipClass,
  containerClass = "",
  size = "md",
}: {
  /** 标签列表（按显示顺序） */
  tags: string[];
  /** 点击标签回调 */
  onSelect: (tag: string) => void;
  /** 每个标签的类名（含选中态样式），由父组件按需传入 */
  chipClass: (tag: string) => string;
  /** flex 容器额外类（如首页的 justify-center） */
  containerClass?: string;
  /** 尺寸档位：sm 首页热门标签 / md 探索页分类标签，与两侧 chip 视觉一致 */
  size?: "sm" | "md";
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chipRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const moreRef = useRef<HTMLButtonElement | null>(null);
  // 需要隐藏的尾部标签数；null = 尚未测量（此时全量渲染供实测，按钮隐藏避免闪现）
  const [overflowCount, setOverflowCount] = useState<number | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [measureKey, setMeasureKey] = useState(0);
  const tagsKey = tags.join("\u0001");

  // 标签内容或窗口尺寸变化 → 回到未测量态，重渲染后重新实测
  useEffect(() => {
    setOverflowCount(null);
  }, [tagsKey, measureKey]);

  useEffect(() => {
    const onResize = () => setMeasureKey((k) => k + 1);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // 全量渲染完成后实测：标签分成几排、第二排末尾还能不能放下「更多」按钮
  useLayoutEffect(() => {
    if (overflowCount !== null) return; // 已测量
    const container = containerRef.current;
    const more = moreRef.current;
    const chips = chipRefs.current.filter(Boolean) as HTMLButtonElement[];
    if (!container || !more || chips.length === 0) {
      setOverflowCount(0);
      return;
    }
    // 按 offsetTop 分组求排号（DOM 顺序渲染，offsetTop 非递减）
    const rowTops: number[] = [];
    for (const chip of chips) {
      if (
        rowTops.length === 0 ||
        chip.offsetTop !== rowTops[rowTops.length - 1]
      ) {
        rowTops.push(chip.offsetTop);
      }
    }
    // 不超过 2 排：无需折叠
    if (rowTops.length <= 2) {
      setOverflowCount(0);
      return;
    }
    const secondRowTop = rowTops[1];
    // 前 2 排的标签总数（第二排的 top 与第一排不同、第三排起不同）
    let visible = chips.filter(
      (c) => c.offsetTop === rowTops[0] || c.offsetTop === secondRowTop
    ).length;
    // 「更多」按钮要在第二排末尾放得下：不够就逐个收回第二排尾部标签
    // （隐藏后续元素不影响前面标签的位置，此预测在全量布局下准确）
    const gapPx = 8;
    const limit = container.clientWidth;
    while (visible > 0) {
      const last = chips[visible - 1];
      if (
        last.offsetLeft + last.offsetWidth + gapPx + more.offsetWidth <=
        limit
      ) {
        break;
      }
      visible -= 1;
    }
    setOverflowCount(chips.length - visible);
  }, [overflowCount]);

  const hidden = expanded ? 0 : (overflowCount ?? 0);
  const visibleTags = hidden > 0 ? tags.slice(0, tags.length - hidden) : tags;
  const collapsed = overflowCount !== null && overflowCount > 0;
  // 未测量时按钮渲染但不可见：只为实测其宽度
  const showToggle = overflowCount === null || collapsed || expanded;

  const toggleSize =
    size === "sm"
      ? "rounded-full border px-3 py-1 text-xs"
      : "rounded-full border px-3.5 py-1.5 text-sm";

  return (
    <div
      ref={containerRef}
      className={`flex flex-wrap items-center gap-2 ${containerClass}`}
    >
      {visibleTags.map((tag, i) => (
        <button
          key={tag}
          ref={(el) => {
            chipRefs.current[i] = el;
          }}
          type="button"
          onClick={() => onSelect(tag)}
          className={chipClass(tag)}
        >
          {tag}
        </button>
      ))}
      {showToggle && (
        <button
          ref={moreRef}
          type="button"
          onClick={() => setExpanded((e) => !e)}
          style={overflowCount === null ? { visibility: "hidden" } : undefined}
          className={`flex items-center gap-1 border-violet-400 bg-violet-500 font-medium text-white transition-colors hover:bg-violet-400 ${toggleSize}`}
        >
          {expanded ? "收起" : "更多"}
          {expanded ? (
            <ChevronUp className="h-3.5 w-3.5" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5" />
          )}
        </button>
      )}
    </div>
  );
}
