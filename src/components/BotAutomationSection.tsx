import { memo } from "react";
import ScheduleFields from "./ScheduleFields";
import type { BotProfile } from "../bots";

interface Props {
  editor: BotProfile;
  patch: (value: Partial<BotProfile>) => void;
  readOnly: boolean;
  busy: boolean;
  preview?: (cron: string, timezone: string) => Promise<{ times: number[] }>;
}

/** Automation tab of the bot editor: schedule, run limit and handoff policy. */
const BotAutomationSection = memo(function BotAutomationSection({ editor, patch, readOnly, busy, preview }: Props) {
  return (
    <>
      <h3>When a task is assigned</h3>
      <ScheduleFields
        cron={editor.default_cron}
        timezone={editor.timezone}
        automatic={editor.automatic}
        disabled={readOnly || busy}
        preview={preview}
        onChange={(v) =>
          patch({
            default_cron: v.cron,
            timezone: v.timezone,
            automatic: v.automatic,
          })
        }
      />
      <div className="bot-fields">
        <label>
          Run time limit (minutes)
          <input
            type="number"
            aria-label="Bot run time limit"
            min={1}
            max={120}
            disabled={readOnly || busy}
            value={editor.max_minutes}
            onChange={(e) => patch({ max_minutes: Number(e.target.value) })}
          />
        </label>
      </div>
      <label className="bot-check">
        <input
          type="checkbox"
          disabled={readOnly || busy}
          checked={editor.allow_handoffs}
          onChange={(e) => patch({ allow_handoffs: e.target.checked })}
        />
        Allow handoffs to teammates
      </label>
      <p className="bot-help">
        One scheduled run at a time. Handoffs carry a summary into the next bot's own provider session, with a maximum of four steps. Three failed runs
        pause a job. Each task has a daily limit of 24 automatic runs.
      </p>
    </>
  );
});

export default BotAutomationSection;
