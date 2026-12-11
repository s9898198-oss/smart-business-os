"use client";
import SmoothButton, { type SmoothButtonProps } from "@/components/smoothui/smooth-button";
import { useFormStatus } from "react-dom";
import { cn } from "@/lib/cn";

type Kind = "primary" | "secondary" | "ghost" | "danger";
const kindClass: Record<Kind, string> = {
  primary: "bg-foreground text-on-foreground hover:bg-primary-hover shadow-none",
  secondary: "bg-surface text-foreground border border-border hover:bg-hover shadow-none",
  ghost: "bg-transparent text-foreground hover:bg-muted shadow-none",
  danger: "bg-surface text-danger border border-border-strong hover:bg-danger-bg shadow-none",
};

export type ButtonProps = Omit<SmoothButtonProps, "variant"> & { kind?: Kind };

/** 平台按鈕：以 Smooth UI SmoothButton 為底，套用黑白灰規範。手機版高度 44px。 */
export function Button({ kind = "secondary", className, size, ...props }: ButtonProps) {
  return (
    <SmoothButton
      variant="default"
      size={size ?? "default"}
      className={cn("h-12 md:h-10 rounded-[12px] px-4 text-[15px] font-semibold", kindClass[kind], className)}
      {...props}
    />
  );
}

/** 表單送出按鈕：送出中自動顯示載入狀態，避免重複送出。 */
export function SubmitButton({ children, ...props }: ButtonProps) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" loading={pending} {...props}>
      {children}
    </Button>
  );
}
