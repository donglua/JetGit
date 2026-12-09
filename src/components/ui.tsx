import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, SelectHTMLAttributes } from "react";
import { Check, ChevronDown, Minus, type LucideIcon } from "lucide-react";
import { useTooltip } from "./Tooltip";

const join = (...classes: Array<string | false | undefined>) => classes.filter(Boolean).join(" ");

const buttonVariants = {
  primary: "border-accent bg-accent text-white hover:border-accent-hover hover:bg-accent-hover",
  secondary: "border-line-strong bg-chrome text-primary hover:bg-hover",
  ghost: "border-transparent text-secondary hover:bg-hover hover:text-primary",
  danger: "border-danger/30 bg-danger/10 text-danger hover:bg-danger/20",
  warning: "border-warning/40 bg-warning/15 text-warning hover:bg-warning/25",
};

const buttonSizes = {
  xs: "min-h-6 gap-1 px-1.5 py-0.5 text-xs",
  sm: "min-h-7 gap-1.5 px-2.5 py-1 text-xs",
  md: "min-h-8 gap-2 px-3 py-1 text-ui leading-snug",
};

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: keyof typeof buttonVariants;
  size?: keyof typeof buttonSizes;
};

export function Button({ variant = "secondary", size = "md", className, type = "button", title, ...props }: ButtonProps) {
  const tooltip = useTooltip(typeof title === "string" ? title : undefined);
  return <button
    type={type}
    title={undefined}
    ref={(node) => { tooltip.ref.current = node; }}
    {...tooltip.handlers}
    className={join(
      "inline-flex max-w-full shrink-0 items-center justify-center rounded-md border font-medium transition-[background-color,border-color,color,transform] duration-[var(--motion-fast)] [&_svg]:shrink-0 motion-safe:active:translate-y-px disabled:pointer-events-none disabled:opacity-40",
      buttonVariants[variant],
      buttonSizes[size],
      className,
    )}
    {...props}
  />;
}

type IconButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  label: string;
  selected?: boolean;
  size?: "sm" | "md" | "lg";
};

export function IconButton({ label, selected = false, size = "md", className, type = "button", title, ...props }: IconButtonProps) {
  const tooltipText = typeof title === "string" ? title : label;
  const tooltip = useTooltip(tooltipText);
  return <button
    type={type}
    aria-label={label}
    title={undefined}
    ref={(node) => { tooltip.ref.current = node; }}
    {...tooltip.handlers}
    aria-pressed={props.onClick ? selected || undefined : undefined}
    className={join(
      "hit-target inline-flex shrink-0 items-center justify-center rounded-md border transition-[background-color,border-color,color,transform] duration-[var(--motion-fast)] hover:bg-hover hover:text-primary motion-safe:active:translate-y-px",
      size === "sm" ? "h-6 w-6" : size === "lg" ? "h-10 w-10" : "h-8 w-8",
      selected ? "border-line bg-active text-primary" : "border-transparent text-secondary",
      className,
    )}
    {...props}
  />;
}

export function PanelHeader({ title, count, actions, className }: { title: string; count?: number; actions?: ReactNode; className?: string }) {
  return <div className={join("flex min-h-10 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-line bg-chrome px-3 py-1", className)}>
    <div className="flex min-w-0 items-center">
      <h2 className="truncate text-ui font-semibold leading-snug tracking-[0.01em] text-primary">{title}</h2>
      {count !== undefined && <span className="tabular ml-2 min-w-5 shrink-0 rounded-full bg-hover px-1.5 py-0.5 text-center font-mono text-[10px] leading-4 text-secondary">{count}</span>}
    </div>
    {actions && <div className="ml-auto flex min-w-0 max-w-full flex-wrap items-center gap-0.5">{actions}</div>}
  </div>;
}

export function EmptyState({ icon: Icon, title, description, action, compact = false }: { icon: LucideIcon; title: string; description?: string; action?: ReactNode; compact?: boolean }) {
  return <div className={join("flex h-full flex-col items-center justify-center px-6 text-center", compact ? "gap-2 py-6" : "gap-3 py-10")}>
    <Icon size={compact ? 24 : 36} strokeWidth={1.5} className="text-muted" aria-hidden="true" />
    <div className={join("font-medium text-primary", compact ? "text-ui" : "text-base")}>{title}</div>
    {description && <p className="max-w-72 text-[13px] leading-5 text-muted">{description}</p>}
    {action && <div className="mt-1">{action}</div>}
  </div>;
}

export function Badge({ children, tone = "neutral", className }: { children: ReactNode; tone?: "neutral" | "accent" | "success" | "warning" | "danger"; className?: string }) {
  const tones = {
    neutral: "border-line bg-hover text-secondary",
    accent: "border-accent/30 bg-accent/15 text-accent-text",
    success: "border-success/30 bg-success/10 text-success",
    warning: "border-warning/30 bg-warning/10 text-warning",
    danger: "border-danger/30 bg-danger/10 text-danger",
  };
  return <span className={join("inline-flex shrink-0 items-center rounded-md border px-1.5 py-0.5 text-[11px] font-medium leading-4", tones[tone], className)}>{children}</span>;
}

export const fieldClassName = "w-full rounded-md border border-line-strong bg-input text-ui text-primary outline-none transition-[border-color,box-shadow] duration-150 placeholder:text-muted focus:border-accent focus:ring-2 focus:ring-accent/20";
export const menuClassName = "rounded-lg border border-line-strong bg-overlay p-1.5 text-ui text-primary shadow-overlay";
export const menuItemClassName = "flex min-h-8 w-full items-center rounded-md px-2.5 py-1 text-left leading-snug text-primary transition-colors duration-150 hover:bg-hover";
export const menuItemDangerClassName = "flex min-h-8 w-full items-center rounded-md px-2.5 py-1 text-left leading-snug text-danger transition-colors duration-150 hover:bg-hover";

export function Select({ className, children, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <span className={join("relative inline-flex", className)}>
    <select {...props} className="h-7 w-full cursor-pointer appearance-none truncate rounded-md border border-line bg-input pl-2 pr-7 text-xs text-secondary outline-none transition-[border-color,box-shadow] duration-150 hover:border-line-strong focus:border-accent focus:ring-2 focus:ring-accent/20">{children}</select>
    <ChevronDown size={12} aria-hidden="true" className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-muted" />
  </span>;
}

export function Checkbox({ indeterminate = false, className, ...props }: InputHTMLAttributes<HTMLInputElement> & { indeterminate?: boolean }) {
  return <span className={join("relative inline-flex h-3.5 w-3.5 shrink-0", className)}>
    <input
      type="checkbox"
      ref={(input) => { if (input) input.indeterminate = indeterminate; }}
      {...props}
      className="peer m-0 h-3.5 w-3.5 cursor-pointer appearance-none rounded-[3px] border border-line-strong bg-input transition-colors duration-150 checked:border-accent checked:bg-accent indeterminate:border-accent indeterminate:bg-accent focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--focus-ring)] disabled:cursor-default disabled:opacity-40"
    />
    <Check size={10} strokeWidth={3} aria-hidden="true" className="pointer-events-none absolute left-[2px] top-[2px] hidden text-white peer-checked:block peer-indeterminate:hidden" />
    <Minus size={10} strokeWidth={3} aria-hidden="true" className="pointer-events-none absolute left-[2px] top-[2px] hidden text-white peer-indeterminate:block" />
  </span>;
}
