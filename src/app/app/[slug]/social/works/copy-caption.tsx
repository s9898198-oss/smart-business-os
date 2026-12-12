"use client";
import ButtonCopy from "@/components/smoothui/button-copy";

/** 複製文案（貼到 IG、LINE 用） */
export function CopyCaption({ text }: { text: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-[12px] text-muted-foreground">
      <ButtonCopy onCopy={() => navigator.clipboard.writeText(text)} className="size-8 min-h-8 min-w-8 p-1.5" />複製文案
    </span>
  );
}
