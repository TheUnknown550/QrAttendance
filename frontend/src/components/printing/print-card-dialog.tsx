import { Printer } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { getErrorMessage } from "../../lib/api";
import { printCards, type CardData, type PrintSettings } from "../../lib/card-print";
import { Button } from "../ui/button";
import { CardPreview } from "./card-preview";

type PrintCardDialogProps = {
  settings: PrintSettings;
  data: CardData;
  reprint?: boolean;
  /** "local" prints on this device; "station" hands the card to the print station via onSend. */
  target?: "local" | "station";
  onSend?: () => Promise<void>;
  onClose: () => void;
};

/** "Print ID card?" prompt shown after a successful scan. */
export function PrintCardDialog({ settings, data, reprint, target = "local", onSend, onClose }: PrintCardDialogProps) {
  const { t } = useTranslation();
  const [isPrinting, setIsPrinting] = useState(false);
  const [error, setError] = useState("");

  async function handlePrint() {
    setIsPrinting(true);
    setError("");
    try {
      if (target === "station" && onSend) {
        await onSend();
      } else {
        await printCards(settings, [data]);
      }
      onClose();
    } catch (printError) {
      setError(getErrorMessage(printError));
    } finally {
      setIsPrinting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-[90] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" onClick={onClose} />
      <div className="relative z-10 w-full max-w-sm rounded-[12px] bg-white p-6 text-slate-900 shadow-[0_24px_80px_rgba(0,0,0,0.25)]">
        <div className="flex items-center gap-3">
          <div className="rounded-[8px] bg-amber-50 p-2 text-amber-700">
            <Printer className="size-5" />
          </div>
          <div className="min-w-0">
            <p className="text-lg font-semibold">{reprint ? t("printing.dialog.reprintTitle") : t("printing.dialog.title")}</p>
            <p className="truncate text-sm text-slate-500">
              {data.firstName} {data.surname}
            </p>
          </div>
        </div>

        <div className="mt-5 flex justify-center rounded-[8px] bg-slate-100 p-4">
          <CardPreview data={data} settings={settings} width={200} />
        </div>

        {error ? <p className="mt-4 rounded-[8px] bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</p> : null}

        <div className="mt-5 flex gap-3">
          <Button autoFocus={false} className="flex-1" onClick={onClose} type="button" variant="secondary">
            {t("printing.dialog.skip")}
          </Button>
          <Button
            autoFocus
            className="flex-1"
            disabled={isPrinting}
            icon={<Printer className="size-4" />}
            onClick={() => void handlePrint()}
            type="button"
          >
            {isPrinting
              ? target === "station"
                ? t("printing.dialog.sending")
                : t("printing.dialog.printing")
              : target === "station"
                ? t("printing.dialog.send")
                : t("printing.dialog.print")}
          </Button>
        </div>
      </div>
    </div>
  );
}
