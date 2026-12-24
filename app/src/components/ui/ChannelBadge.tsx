/** A dev or test build says so, next to the logo (none in production). */
export function ChannelBadge() {
  if (__KEDO_CHANNEL__ === "production") return null;
  return (
    <span
      title={`A ${__KEDO_CHANNEL__} build: its own settings, sign-ins and data`}
      className="rounded bg-warn-bg px-1.5 py-px text-[10px] font-semibold tracking-wide text-warn-fg uppercase"
    >
      {__KEDO_CHANNEL__}
    </span>
  );
}
