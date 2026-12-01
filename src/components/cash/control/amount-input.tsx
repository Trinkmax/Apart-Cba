"use client";

import * as React from "react";
import { parseAmountInput } from "@/lib/format";
import { cn } from "@/lib/utils";

const SYMBOL: Record<string, string> = { ARS: "$", USD: "US$", EUR: "€" };

/**
 * Un importe como lo escribe la gente («96.420», «79.685,95», «1500»): texto,
 * teclado numérico en el celular, el símbolo de la moneda adelante y la regla
 * única de separadores (`parseAmountInput`). Al salir del campo se reescribe
 * en es-AR para que se lea igual que en el resto de la pantalla.
 */
export function AmountInput({
  value,
  onChange,
  currency = "ARS",
  size = "md",
  className,
  invalid,
  ...rest
}: {
  value: string;
  onChange: (text: string) => void;
  currency?: string;
  size?: "md" | "lg";
  invalid?: boolean;
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "size">) {
  const symbol = SYMBOL[currency] ?? currency;
  return (
    <div
      className={cn(
        "flex items-center rounded-lg border bg-background transition-colors focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/30",
        size === "lg" ? "h-14 px-4" : "h-10 px-3",
        invalid && "border-rose-400 focus-within:border-rose-500 focus-within:ring-rose-500/20",
        className,
      )}
    >
      <span className={cn("shrink-0 text-muted-foreground tabular-nums", size === "lg" ? "mr-2 text-xl" : "mr-1.5 text-sm")}>{symbol}</span>
      <input
        {...rest}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onBlur={(e) => {
          const n = parseAmountInput(value);
          if (n !== null) onChange(formatTyped(n));
          rest.onBlur?.(e);
        }}
        className={cn(
          "min-w-0 flex-1 bg-transparent tabular-nums outline-none placeholder:text-muted-foreground/50",
          size === "lg" ? "text-2xl font-semibold tracking-tight" : "text-[15px]",
        )}
      />
    </div>
  );
}

/** 1234567.5 → «1.234.567,50»; 1500 → «1.500». */
export function formatTyped(n: number): string {
  const decimals = Math.round(Math.abs(n) * 100) % 100 === 0 ? 0 : 2;
  return n.toLocaleString("es-AR", { minimumFractionDigits: decimals, maximumFractionDigits: 2 });
}
