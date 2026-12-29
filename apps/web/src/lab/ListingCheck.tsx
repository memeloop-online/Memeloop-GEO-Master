import { Button } from "@fluentui/react-components";
import { useTranslation } from "react-i18next";
import type { Ref } from "react";
import type { runExperiment } from "./experiment";

export function ListingCheck({
  ref,
  result: { reference, before, after },
  onCorrect,
  busy,
}: {
  ref: Ref<HTMLElement>;
  result: ReturnType<typeof runExperiment>;
  onCorrect?: () => void;
  busy: boolean;
}) {
  const { t } = useTranslation("lab");
  const original = before.find((row) => row.listingCheck)!;
  const current = after?.find((row) => row.target_id === original.target_id);
  const check = (current ?? original).listingCheck!;
  return (
    <section
      ref={ref}
      tabIndex={-1}
      className="lab-check"
      aria-label={t("checkListing")}
    >
      <div className="lab-toolbar">
        <strong>{t("checkListing")}</strong>
        <span aria-live="polite">{t(check.status)}</span>
      </div>
      <p>
        {reference.source} · {t("version", { n: reference.revision })} ·{" "}
        {reference.current}
      </p>
      <small>
        {original.conditions.model} · {original.conditions.question}
      </small>
      {current && (
        <p>
          {t("before")} · {original.listingCheck?.quote}
        </p>
      )}
      {check.quote && (
        <p>
          {t(current ? "after" : "before")} · {check.quote}
        </p>
      )}
      {onCorrect && (
        <Button size="small" disabled={busy} onClick={onCorrect}>
          {t("correctListing")}
        </Button>
      )}
    </section>
  );
}
