"use client";

import { useEffect, useRef } from "react";
import { markCleaningBriefSeen } from "@/lib/actions/cleaning-brief";

/** Lo que tarda en leerse un renglón: pasar de largo scrolleando no cuenta. */
const READ_MS = 1200;

/**
 * Avisa que la nota estuvo en pantalla, una vez por versión. Es lo que la
 * administración ve como «Luz la vio»: sin un botón de «leído» que quien está
 * limpiando tendría que acordarse de tocar.
 */
export function useBriefSeen<T extends HTMLElement>(taskId: string, pending: boolean) {
  const ref = useRef<T>(null);
  useEffect(() => {
    const node = ref.current;
    if (!pending || !node) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const stop = () => {
      if (timer) clearTimeout(timer);
      timer = null;
    };
    const observer = new IntersectionObserver(
      ([entry]) => {
        // Una nota larga puede no entrar entera: alcanza con que llene la pantalla.
        const visible =
          entry.isIntersecting &&
          (entry.intersectionRatio >= 0.6 ||
            entry.intersectionRect.height >= window.innerHeight * 0.5);
        if (!visible) {
          stop();
          return;
        }
        timer ??= setTimeout(() => {
          observer.disconnect();
          // Si falla no se avisa nada: se vuelve a intentar al abrir la pantalla.
          markCleaningBriefSeen(taskId).catch(() => {});
        }, READ_MS);
      },
      { threshold: [0, 0.3, 0.6, 1] },
    );
    observer.observe(node);
    return () => {
      stop();
      observer.disconnect();
    };
  }, [taskId, pending]);
  return ref;
}
