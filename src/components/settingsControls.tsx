import { createContext, useContext, useId, type ReactNode } from "react";
import Icon from "./Icon";
import { ranges, type Preferences } from "../preferences";

/** Search text shared by the settings groups so rows can filter themselves. */
export const Search = createContext("");

export function Group({ title, children }: { title: string; children: ReactNode }) {
  const query = useContext(Search);
  return (
    <section className="settings-group">
      <h3>{title}</h3>
      <Search.Provider value={title.toLowerCase().includes(query) ? "" : query}>
        {children}
      </Search.Provider>
    </section>
  );
}

export function Setting({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: (id: string, hintId: string) => ReactNode;
}) {
  const query = useContext(Search);
  const id = useId();
  if (query && !`${label} ${hint || ""}`.toLowerCase().includes(query))
    return null;
  return (
    <div className="setting-row">
      <div className="setting-copy">
        <label htmlFor={id} id={`${id}-label`}>
          {label}
        </label>
        {hint && <p id={`${id}-hint`}>{hint}</p>}
      </div>
      <div className="setting-control">
        {children(id, hint ? `${id}-hint` : "")}
      </div>
    </div>
  );
}

export function Slider({
  label,
  hint,
  name,
  value,
  change,
  unit = "",
  disabled = false,
}: {
  label: string;
  hint?: string;
  name: keyof Preferences;
  value: number;
  change: (value: number) => void;
  unit?: string;
  disabled?: boolean;
}) {
  const [min, max, step] = ranges[name]!;
  return (
    <Setting label={label} hint={hint}>
      {(id, description) => (
        <div className="settings-slider">
          <input
            id={id}
            type="range"
            min={min}
            max={max}
            step={step}
            value={value}
            onChange={(e) => change(Number(e.target.value))}
            aria-describedby={description || undefined}
            aria-valuetext={`${value}${unit}`}
            disabled={disabled}
          />
          <output htmlFor={id} aria-hidden="true">
            {value}
            {unit}
          </output>
        </div>
      )}
    </Setting>
  );
}

export function Select({
  label,
  hint,
  value,
  options,
  change,
}: {
  label: string;
  hint?: string;
  value: string;
  options: [string, string][];
  change: (value: string) => void;
}) {
  return (
    <Setting label={label} hint={hint}>
      {(id, description) => (
        <select
          id={id}
          value={value}
          onChange={(e) => change(e.target.value)}
          aria-describedby={description || undefined}
        >
          {options.map(([value, title]) => (
            <option value={value} key={value}>
              {title}
            </option>
          ))}
        </select>
      )}
    </Setting>
  );
}

export function Toggle({
  label,
  hint,
  value,
  change,
  disabled = false,
}: {
  label: string;
  hint?: string;
  value: boolean;
  change: () => void;
  disabled?: boolean;
}) {
  return (
    <Setting label={label} hint={hint}>
      {(id, description) => (
        <button
          id={id}
          className="settings-switch"
          type="button"
          role="switch"
          aria-checked={value}
          aria-labelledby={`${id}-label`}
          aria-describedby={description || undefined}
          onClick={change}
          disabled={disabled}
        >
          <span />
        </button>
      )}
    </Setting>
  );
}

export function Color({
  label,
  hint,
  value,
  fallback,
  change,
}: {
  label: string;
  hint: string;
  value: string;
  fallback: string;
  change: (value: string) => void;
}) {
  return (
    <Setting label={label} hint={hint}>
      {(id, description) => (
        <div className="settings-color">
          <input
            id={id}
            type="color"
            value={value || fallback}
            aria-describedby={description}
            onChange={(e) => change(e.target.value)}
          />
          <span>{(value || fallback).toUpperCase()}</span>
          <button
            type="button"
            aria-label={`Reset ${label.toLowerCase()}`}
            disabled={!value}
            onClick={() => change("")}
          >
            <Icon name="reset" size={14} />
          </button>
        </div>
      )}
    </Setting>
  );
}
