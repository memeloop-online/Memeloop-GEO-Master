import { useState } from "react";
import {
  Button,
  Field,
  Input,
  Select,
  Textarea,
} from "@fluentui/react-components";
import { useTranslation } from "react-i18next";
import type { QuestionSubject } from "../api/questions";
import "../i18n/measurementFocus";
import "../i18n/questionSubjects";

type Props = {
  text: string;
  value: QuestionSubject[] | undefined;
  onChange?: (value: QuestionSubject[] | undefined) => void;
};

export const subjectKinds = [
  "product",
  "restaurant",
  "brand",
  "service",
  "other",
] as const;

export function QuestionSubjects({ text, value, onChange }: Props) {
  const { t } = useTranslation("questionSubjects");
  const [adding, setAdding] = useState(false);
  const labels = value?.map(
    ({ name, kind }) => `${name} (${t(`measurementFocus:kind_${kind}`)})`,
  );
  if (!onChange) {
    if (!labels) return null;
    return (
      <span>{labels.length ? t("named") + labels.join(" · ") : t("open")}</span>
    );
  }
  const change = (next: Props["value"]) => {
    setAdding(false);
    onChange(next);
  };
  return (
    <div
      role="group"
      aria-label={t("title")}
      style={{ gridColumn: "1 / -1", minWidth: 0, overflowWrap: "anywhere" }}
    >
      <strong>{t(!value ? "pending" : value.length ? "named" : "open")}</strong>
      {labels?.map((subject, index) => (
        <div key={subject}>
          {subject}{" "}
          <Button
            type="button"
            appearance="subtle"
            size="small"
            aria-label={t("removeSubject", { subject })}
            onClick={() => {
              const remaining = value?.filter((_, i) => i !== index);
              change(remaining?.length ? remaining : undefined);
            }}
          >
            {t("remove")}
          </Button>
        </div>
      ))}
      <div>{t("hint")}</div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
        {!adding && (
          <Button type="button" size="small" onClick={() => setAdding(true)}>
            {t("add")}
          </Button>
        )}
        {value?.length !== 0 && (
          <Button type="button" size="small" onClick={() => change([])}>
            {t("markOpen")}
          </Button>
        )}
        {value && (
          <Button type="button" size="small" onClick={() => change(undefined)}>
            {t("reset")}
          </Button>
        )}
      </div>
      {adding && (
        <SubjectInput
          key={text}
          text={text}
          value={value}
          onChange={change}
          onCancel={() => setAdding(false)}
        />
      )}
    </div>
  );
}

function SubjectInput({
  text,
  value,
  onChange,
  onCancel,
}: Required<Props> & { onCancel: () => void }) {
  const { t } = useTranslation("questionSubjects");
  const [input, setInput] = useState("");
  const [kind, setKind] = useState<QuestionSubject["kind"] | "">("");
  const name = input.trim();
  const error = !text.includes(name)
    ? t("mismatch")
    : value?.some((item) => item.name === name && item.kind === kind)
      ? t("duplicate")
      : undefined;
  return (
    <div style={{ display: "grid", gap: 6 }}>
      <Field label={t("select")}>
        <Textarea
          readOnly
          value={text}
          onSelect={({ currentTarget: field }) => {
            if (field.selectionStart !== field.selectionEnd)
              setInput(
                field.value.slice(field.selectionStart, field.selectionEnd),
              );
          }}
        />
      </Field>
      <Field label={t("name")} validationMessage={error}>
        <Input value={input} onChange={(_, data) => setInput(data.value)} />
      </Field>
      <Field label={t("measurementFocus:kind")}>
        <Select
          value={kind}
          onChange={(_, data) => setKind(data.value as typeof kind)}
        >
          <option value="">{t("chooseKind")}</option>
          {subjectKinds.map((key) => (
            <option key={key} value={key}>
              {t(`measurementFocus:kind_${key}`)}
            </option>
          ))}
        </Select>
      </Field>
      <div>
        <Button
          type="button"
          disabled={!name || !kind || !!error}
          onClick={() => kind && onChange([...(value ?? []), { name, kind }])}
        >
          {t("confirm")}
        </Button>{" "}
        <Button type="button" onClick={onCancel}>
          {t("cancel")}
        </Button>
      </div>
    </div>
  );
}
