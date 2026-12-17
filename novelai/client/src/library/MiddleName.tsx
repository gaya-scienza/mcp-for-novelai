/** Let the prefix take the ellipsis, keeping the identifying suffix and the full accessible name. */
export function MiddleName({ name }: { name: string }) {
  const characters = Array.from(name);
  if (characters.length < 9) return <span className="lib-short-name" title={name}>{name}</span>;
  const tail = Math.min(12, Math.floor(characters.length / 2));
  return <span className="lib-middle-name" title={name}>
    <span>{characters.slice(0, -tail).join('')}</span><span><bdi>{characters.slice(-tail).join('')}</bdi></span>
  </span>;
}
