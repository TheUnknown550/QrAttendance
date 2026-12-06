import { useEffect, useRef, useState, type ReactNode } from "react";
import { buildCardDocument, getCardSize, prepareCardFrame, PX_PER_MM, type CardData, type PrintSettings } from "../../lib/card-print";

type CardPreviewProps = {
  settings: PrintSettings;
  data: CardData;
  /** Rendered width of the preview in CSS pixels. */
  width: number;
  /** Optional overlay (e.g. drag handles) positioned over the card in preview pixels. */
  children?: ReactNode;
  className?: string;
};

/** Renders the exact HTML that will be printed, scaled down to fit the given width. */
export function CardPreview({ settings, data, width, children, className }: CardPreviewProps) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [html, setHtml] = useState("");
  const { widthMm, heightMm } = getCardSize(settings);
  const naturalWidth = widthMm * PX_PER_MM;
  const naturalHeight = heightMm * PX_PER_MM;
  const scale = width / naturalWidth;

  useEffect(() => {
    let cancelled = false;
    buildCardDocument(settings, [data], { preview: true }).then((next) => {
      if (!cancelled) setHtml(next);
    });
    return () => {
      cancelled = true;
    };
  }, [settings, data]);

  return (
    <div
      className={className}
      style={{
        position: "relative",
        width,
        height: naturalHeight * scale,
        overflow: "hidden",
        background: "#fff",
        boxShadow: "0 0 0 1px rgba(15,23,42,0.15), 0 8px 24px rgba(15,23,42,0.12)",
        borderRadius: 4,
      }}
    >
      <iframe
        ref={iframeRef}
        onLoad={() => {
          if (iframeRef.current) void prepareCardFrame(iframeRef.current);
        }}
        sandbox="allow-same-origin"
        srcDoc={html}
        style={{
          width: naturalWidth,
          height: naturalHeight,
          border: 0,
          transform: `scale(${scale})`,
          transformOrigin: "0 0",
          pointerEvents: "none",
          display: "block",
        }}
        tabIndex={-1}
        title="Card preview"
      />
      {children}
    </div>
  );
}
