"use client";

import * as React from "react";
import { openTex, originOf } from "@/components/mobile/shell-store";
import { TexAvatar } from "@/components/tex/tex-avatar";
import { cn } from "@/lib/utils";

/** Un botón que abre a Tex con la pregunta ya hecha. Sólo se muestra si la organización tiene a Tex. */
export function AskTex({ prompt, children, className }: { prompt: string; children: React.ReactNode; className?: string }) {
  const ref = React.useRef<HTMLButtonElement>(null);
  return (
    <button
      ref={ref}
      type="button"
      onClick={() => openTex({ origin: originOf(ref.current), prompt })}
      className={cn(
        "inline-flex h-9 items-center gap-1.5 rounded-full border border-black/[0.08] bg-[#eef6ff] pl-1 pr-3 text-[13px] font-semibold text-[#0b3d68] transition-colors hover:bg-[#dcefff] dark:border-white/10 dark:bg-[#123250] dark:text-[#cfe7ff]",
        className,
      )}
    >
      <TexAvatar mood="face" className="size-7" />
      {children}
    </button>
  );
}
