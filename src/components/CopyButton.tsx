import { useState } from "react";
import Icon from "./Icon";
import { copyText } from "./clip";

export default function CopyButton({
  text,
  variant = "msg",
}: {
  text: string;
  variant?: "msg" | "tool";
}) {
  const [copied, setCopied] = useState(false);
  const isTool = variant === "tool";
  return (
    <button
      type="button"
      className={`${isTool ? "tool-output-copy" : "msg-copy"}${copied ? " copied" : ""}`}
      aria-label={copied ? (isTool ? "Tool output copied" : "Message copied") : (isTool ? "Copy tool output" : "Copy message")}
      title={copied ? "Copied" : (isTool ? "Copy output" : "Copy message")}
      onClick={(e) => {
        if (isTool) e.stopPropagation();
        void copyText(text).then((ok) => {
          if (!ok) return;
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1200);
        });
      }}
    >
      <Icon name={copied ? "check" : "copy"} size={isTool ? 12 : 15} />
      {isTool ? (
        <span>{copied ? "Copied" : "Copy"}</span>
      ) : (
        copied && <span className="copy-feedback" role="status">Copied</span>
      )}
    </button>
  );
}
