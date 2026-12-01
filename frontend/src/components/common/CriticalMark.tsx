import React from "react";
import { Tooltip } from "@mui/material";
import ReportIcon from "@mui/icons-material/Report";
import { useTranslation } from "react-i18next";

/** The small mark a list puts beside an object that is marked critical. */
const CriticalMark: React.FC<{ critical?: boolean }> = ({ critical }) => {
  const { t } = useTranslation();
  if (!critical) return null;
  return (
    <Tooltip title={t("critical.label")}>
      <ReportIcon color="error" aria-label={t("critical.label")} sx={{ fontSize: 16, ml: 0.5, flexShrink: 0 }} />
    </Tooltip>
  );
};

export default CriticalMark;
