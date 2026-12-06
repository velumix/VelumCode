import { memo } from "react";
import BotAvatar from "./BotAvatar";
import ModelControls from "./ModelControls";
import { botPresets, type BotProfile } from "../bots";
import { providerNames, type ModelCatalog, type Provider } from "../providers";

interface Props {
  editor: BotProfile;
  patch: (value: Partial<BotProfile>) => void;
  readOnly: boolean;
  busy: boolean;
  upload: (file: File) => Promise<void>;
  run: (fn: () => Promise<void>) => Promise<void>;
  loadModels: (p: Provider, refresh: boolean) => Promise<ModelCatalog>;
}

/** Identity tab of the bot editor: presets, avatar, name, provider and model. */
const BotIdentitySection = memo(function BotIdentitySection({ editor, patch, readOnly, busy, upload, run, loadModels }: Props) {
  return (
    <>
      {!editor.revision && !readOnly && (
        <details className="bot-presets">
          <summary>Start with a preset</summary>
          <p className="bot-help">
            Use a starting personality and working style. Your provider and model stay selected. You can edit everything before saving.
          </p>
          <div>
            {botPresets.map((preset) => (
              <button
                type="button"
                key={preset.id}
                disabled={busy}
                onClick={() =>
                  patch({
                    name: editor.name || preset.name,
                    role: preset.role,
                    color: preset.color,
                    soul: preset.soul,
                    agent: preset.agent,
                    automatic: true,
                  })
                }
              >
                {preset.name}
                <small>{preset.role}</small>
              </button>
            ))}
          </div>
        </details>
      )}
      <div className="bot-picture">
        <BotAvatar bot={editor} size={72} status={editor.enabled ? "idle" : "disabled"} />
        <div>
          <label className="bot-file-button">
            Upload picture
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              disabled={readOnly || busy}
              onChange={async (e) => {
                const input = e.currentTarget;
                const file = input.files?.[0];
                // Android's picker-backed file must stay selected until
                // the asynchronous decoder has finished reading it.
                if (file) await run(() => upload(file));
                input.value = "";
              }}
            />
          </label>
          {editor.avatar && (
            <button type="button" disabled={readOnly || busy} onClick={() => patch({ avatar: "" })}>
              Use energy orb
            </button>
          )}
        </div>
        <label>
          Accent
          <input
            type="color"
            aria-label="Bot accent color"
            value={editor.color}
            disabled={readOnly || busy}
            onChange={(e) => patch({ color: e.target.value })}
          />
        </label>
      </div>
      <div className="bot-fields">
        <label>
          Name
          <input
            aria-label="Bot name"
            autoFocus
            required
            maxLength={80}
            disabled={readOnly || busy}
            value={editor.name}
            placeholder="Grokbot"
            onChange={(e) => patch({ name: e.target.value })}
          />
        </label>
        <label>
          Specialty
          <input
            aria-label="Bot specialty"
            maxLength={500}
            disabled={readOnly || busy}
            value={editor.role}
            placeholder="Implementation, code review, research…"
            onChange={(e) => patch({ role: e.target.value })}
          />
        </label>
      </div>
      <label>
        Preferred provider
        <select
          aria-label="Bot preferred provider"
          value={editor.provider}
          disabled={readOnly || busy}
          onChange={(e) =>
            patch({
              provider: e.target.value as Provider,
              options: { model: "", reasoning: "" },
            })
          }
        >
          {Object.entries(providerNames).map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <ModelControls
        provider={editor.provider}
        options={editor.options}
        disabled={readOnly || busy}
        load={loadModels}
        onChange={async (options) => patch({ options })}
      />
      <p className="bot-help">Used for new conversations and scheduled work. Switching providers keeps this bot's identity and memory.</p>
      <label className="bot-check">
        <input type="checkbox" checked={editor.enabled} disabled={readOnly || busy} onChange={(e) => patch({ enabled: e.target.checked })} />
        Bot enabled
      </label>
    </>
  );
});

export default BotIdentitySection;
