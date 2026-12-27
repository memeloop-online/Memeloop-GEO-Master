import { createRoot } from "react-dom/client";
import {
  Button,
  FluentProvider,
  webLightTheme,
} from "@fluentui/react-components";
import { useTranslation } from "react-i18next";
import ExperimentPage from "./ExperimentPage";
import type { RunRequest, runExperiment } from "./experiment";
import "./standalone.css";

async function runMock(
  request: RunRequest,
): Promise<ReturnType<typeof runExperiment>> {
  const response = await fetch("/__lab/run", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
  });
  if (!response.ok) throw new Error();
  return response.json();
}

function LanguageControl() {
  const { i18n } = useTranslation("lab");
  const en = i18n.resolvedLanguage === "en";
  return (
    <Button
      onClick={() => {
        const lang = en ? "zh-CN" : "en";
        document.documentElement.lang = lang;
        void i18n.changeLanguage(lang);
      }}
    >
      {en ? "简体中文" : "English"}
    </Button>
  );
}

createRoot(document.getElementById("root")!).render(
  <FluentProvider theme={webLightTheme}>
    <main className="lab-standalone">
      <ExperimentPage
        run={location.protocol === "file:" ? undefined : runMock}
        languageControl={<LanguageControl />}
      />
    </main>
  </FluentProvider>,
);
