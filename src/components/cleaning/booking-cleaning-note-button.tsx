"use client";

import { useState } from "react";
import dynamic from "next/dynamic";
import { Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";

const CleaningBriefDialog = dynamic(() =>
  import("./cleaning-brief-dialog").then((m) => m.CleaningBriefDialog),
);

/** «Nota para limpieza» en la ficha de una reserva. */
export function BookingCleaningNoteButton({ bookingId }: { bookingId: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="outline" size="sm" className="gap-2" onClick={() => setOpen(true)}>
        <Sparkles size={14} aria-hidden /> Nota para limpieza
      </Button>
      {open && <CleaningBriefDialog target={{ bookingId }} open={open} onOpenChange={setOpen} />}
    </>
  );
}
