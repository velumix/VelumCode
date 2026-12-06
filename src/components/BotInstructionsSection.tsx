import { memo } from "react";
import { MAX_SKILLS_PER_CHAT, type InstalledSkill } from "../skills";
import type { BotProfile } from "../bots";

interface Props {
  editor: BotProfile;
  patch: (value: Partial<BotProfile>) => void;
  readOnly: boolean;
  busy: boolean;
  skills?: InstalledSkill[];
  openFolder?: (id: string) => Promise<void>;
  run: (fn: () => Promise<void>) => Promise<void>;
}

/** Instructions tab of the bot editor: soul, agent notes, skills and memory policy. */
const BotInstructionsSection = memo(function BotInstructionsSection({ editor, patch, readOnly, busy, skills, openFolder, run }: Props) {
  return (
    <>
      <label>
        soul.md{" "}
        <span className="bot-help">
          Personality, voice, values, and identity. {"{{name}}"} uses the profile name.
        </span>
        <textarea
          aria-label="soul.md"
          rows={8}
          maxLength={12000}
          disabled={readOnly || busy}
          value={editor.soul}
          onChange={(e) => patch({ soul: e.target.value })}
        />
      </label>
      <label>
        agent.md{" "}
        <span className="bot-help">How this bot works, verifies results, and collaborates.</span>
        <textarea
          aria-label="agent.md"
          rows={8}
          maxLength={12000}
          disabled={readOnly || busy}
          value={editor.agent}
          onChange={(e) => patch({ agent: e.target.value })}
        />
      </label>
      {skills && (
        <div>
          <span>
            Default skills{" "}
            <span className="bot-help">
              New chats and scheduled runs start with these on. They can still be changed per conversation.
            </span>
          </span>
          {!skills.filter((s) => s.enabled).length && (
            <p className="bot-help">No enabled skills yet. Add some from Skills in the sidebar.</p>
          )}
          {skills
            .filter((s) => s.enabled)
            .map((s) => {
              const on = (editor.skill_ids || []).includes(s.manifest.id);
              const atCap = !on && (editor.skill_ids || []).length >= MAX_SKILLS_PER_CHAT;
              return (
                <label className="bot-check" key={s.manifest.id}>
                  <input
                    type="checkbox"
                    checked={on}
                    disabled={readOnly || busy || atCap}
                    onChange={(e) =>
                      patch({
                        skill_ids: e.target.checked
                          ? [...(editor.skill_ids || []).filter((id) => id !== s.manifest.id), s.manifest.id]
                          : (editor.skill_ids || []).filter((id) => id !== s.manifest.id),
                      })
                    }
                  />
                  {s.manifest.name}
                </label>
              );
            })}
        </div>
      )}
      {openFolder && (
        <button type="button" disabled={!editor.revision || busy} onClick={() => void run(() => openFolder(editor.id))}>
          Open bot folder
        </button>
      )}
      <label className="bot-check">
        <input
          type="checkbox"
          checked={editor.shared_memory}
          disabled={readOnly || busy}
          onChange={(e) => patch({ shared_memory: e.target.checked })}
        />
        Also recall shared and project memory
      </label>
      <label>
        Combined memory budget
        <select
          aria-label="Bot memory budget"
          value={editor.memory_budget}
          disabled={readOnly || busy}
          onChange={(e) => patch({ memory_budget: Number(e.target.value) })}
        >
          <option value={1000}>1 KB · minimal</option>
          <option value={3000}>3 KB · balanced</option>
          <option value={8000}>8 KB · more context</option>
        </select>
      </label>
      <p className="bot-help">
        Only relevant excerpts are recalled. Private notes belong to this bot and are kept across provider changes. Memory settings control whether
        new notes need review.
      </p>
    </>
  );
});

export default BotInstructionsSection;
