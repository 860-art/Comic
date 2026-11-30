"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Search, X } from "lucide-react";

/**
 * 全站搜索框：提交后跳到首页 /?q=关键词，由首页完成真实搜索（书名/作者/标签）。
 * 首页顶部还有一个大搜索框；这里是桌面端导航栏的快速入口。
 */
export default function SearchBar() {
  const router = useRouter();
  const [keyword, setKeyword] = useState("");

  // 已在首页且 URL 带 ?q= 时，输入框显示当前搜索词（刷新/分享链接也能同步）
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get("q") ?? "";
    if (q) setKeyword(q);
  }, []);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const q = keyword.trim();
    router.push(q ? `/?q=${encodeURIComponent(q)}` : "/");
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="flex items-center gap-2 rounded-md border border-zinc-200 bg-zinc-50 px-3 py-1.5 focus-within:border-violet-400"
    >
      <Search className="h-4 w-4 shrink-0 text-zinc-400" />
      <input
        type="search"
        value={keyword}
        onChange={(e) => setKeyword(e.target.value)}
        placeholder="搜索漫画…"
        aria-label="搜索漫画"
        className="min-w-0 w-full bg-transparent text-sm outline-none placeholder:text-zinc-400"
      />
      {keyword && (
        <button
          type="button"
          onClick={() => setKeyword("")}
          aria-label="清除搜索"
          className="shrink-0 text-zinc-400 hover:text-zinc-700"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </form>
  );
}
