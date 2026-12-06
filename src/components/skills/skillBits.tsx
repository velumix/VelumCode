export function Tags({ tags }: { tags: string[] }) {
  if (!tags.length) return null;
  return (
    <span className="skill-tags">
      {tags.map((t) => (
        <span className="skill-tag" key={t}>
          {t}
        </span>
      ))}
    </span>
  );
}

export const CATEGORIES = [
  "All",
  "Review",
  "Coding",
  "UI/UX",
  "Security",
  "Testing",
  "Research",
  "Git",
];
