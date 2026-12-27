import { lazy, Suspense, useState } from "react";
import {
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  DialogTrigger,
  Spinner,
} from "@fluentui/react-components";
import { DismissRegular } from "@fluentui/react-icons";
import { useTranslation } from "react-i18next";

const ExperimentPage = lazy(() => import("../lab/ExperimentPage"));

export function MeasurementExampleDialog() {
  const { t } = useTranslation("chatMeasurementGuidance");
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={(_, data) => setOpen(data.open)}>
      <DialogTrigger disableButtonEnhancement>
        <Button appearance="subtle" type="button" size="small">
          {t("tryExample")}
        </Button>
      </DialogTrigger>
      <DialogSurface className="measurement-example-dialog">
        <DialogBody>
          <DialogTitle
            action={
              <DialogTrigger disableButtonEnhancement action="close">
                <Button
                  icon={<DismissRegular />}
                  aria-label={t("closeExample")}
                  appearance="subtle"
                />
              </DialogTrigger>
            }
          >
            {t("exampleTitle")}
          </DialogTitle>
          <DialogContent>
            {open && (
              <Suspense fallback={<Spinner label={t("loadingExample")} />}>
                <ExperimentPage />
              </Suspense>
            )}
          </DialogContent>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
