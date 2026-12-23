import { useEffect, useRef, useState } from "react";

export function SlaWorkflowPage() {
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(360);
  useEffect(() => {
    const resize = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow || event.data?.type !== "nova-sla-guide-height") return;
      const { height } = event.data;
      if (typeof height === "number" && Number.isFinite(height) && height > 0 && height < 30_000) {
        setHeight(Math.ceil(height));
      }
    };
    window.addEventListener("message", resize);
    return () => window.removeEventListener("message", resize);
  }, []);

  return <section className="workboard workflow-page" aria-labelledby="sla-workflow-title">
    <header className="workflow-intro">
      <h1 id="sla-workflow-title">Flusso SLA</h1>
      <p>Presidio NOVA · Indicatori, formule e timestamp di riferimento</p>
    </header>
    <iframe ref={frame} className="sla-workflow-guide" title="SLA NOVA · Guida operativa" height={height}
      onLoad={() => frame.current?.contentWindow?.postMessage({ type: "nova-sla-guide-measure" }, "*")}
      sandbox="allow-scripts" src="/sla-workflow-guide.html?embedded=1" />
  </section>;
}
