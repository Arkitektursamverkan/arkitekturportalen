import React, { useEffect, useState } from "react";
import { Autocomplete, Box, MenuItem, TextField, Typography, type TextFieldProps } from "@mui/material";
import { useTranslation } from "react-i18next";
import { usePeopleSearch } from "@/api/directory";
import { useAttributeValues } from "@/api/nodes";

type Shared = Omit<TextFieldProps, "onChange" | "value" | "select"> & {
  value: string;
  onChange: (value: string) => void;
};

/**
 * A field that takes a person: the name is looked up in the directory while
 * it is typed, and the person's name is what is stored – the way the source
 * has it. A name that is not in the directory can still be typed.
 */
const PersonInput: React.FC<Shared> = ({ value, onChange, ...rest }) => {
  const { t } = useTranslation();
  const [asked, setAsked] = useState(value);
  useEffect(() => {
    const id = window.setTimeout(() => setAsked(value), 250);
    return () => window.clearTimeout(id);
  }, [value]);
  const { data = [] } = usePeopleSearch(asked);
  return (
    <Autocomplete
      freeSolo fullWidth={rest.fullWidth} size="small"
      options={data}
      filterOptions={(x) => x}
      getOptionLabel={(o) => (typeof o === "string" ? o : o.name)}
      inputValue={value}
      onInputChange={(_e, v, reason) => { if (reason !== "reset") onChange(v); }}
      onChange={(_e, v) => { if (v) onChange(typeof v === "string" ? v : v.name); }}
      renderOption={(props, o) => (
        <Box component="li" {...props} key={`${o.name}-${o.email ?? ""}`}>
          <Box>
            <Typography variant="body2">{o.name}</Typography>
            <Typography variant="caption" sx={{ color: "text.secondary" }}>
              {[o.department, o.email].filter(Boolean).join(" · ")}
            </Typography>
          </Box>
        </Box>
      )}
      // Nothing is listed until something is typed – say so in the empty field.
      renderInput={(params) => <TextField {...params} placeholder={t("common.personSearch")} {...rest} />}
    />
  );
};

/**
 * Free text that offers the values other objects already have in the field –
 * so that the same supplier is written the same way. Anything else can still
 * be typed.
 */
const SuggestInput: React.FC<Shared & { attribute: string }> = ({ value, onChange, attribute, ...rest }) => {
  const { data = [] } = useAttributeValues(attribute);
  return (
    <Autocomplete
      freeSolo fullWidth={rest.fullWidth} size="small"
      options={data}
      inputValue={value}
      onInputChange={(_e, v, reason) => { if (reason !== "reset") onChange(v); }}
      onChange={(_e, v) => { if (v) onChange(v); }}
      renderInput={(params) => <TextField {...params} {...rest} />}
    />
  );
};

/**
 * One field in a form: free text, a list to pick from when the field has
 * fixed choices, or a directory look-up when it takes a person. A value the
 * object already has stays selectable even if it is not among the choices (a
 * sync may have brought it), marked as such.
 */
const FieldInput: React.FC<
  Shared & {
    options?: string[];
    person?: boolean;
    /** The attribute whose values in use are offered while typing. */
    suggest?: string;
    /** Shown after a value that is not among the choices. */
    outsideLabel?: string;
  }
> = ({ value, options, person, suggest, onChange, outsideLabel = "", ...rest }) => {
  if (person) return <PersonInput value={value} onChange={onChange} {...rest} />;
  if (suggest && (!options || options.length === 0)) {
    return <SuggestInput value={value} onChange={onChange} attribute={suggest} {...rest} />;
  }
  if (!options || options.length === 0) {
    return <TextField {...rest} value={value} onChange={(e) => onChange(e.target.value)} />;
  }
  const outside = value !== "" && !options.includes(value);
  return (
    <TextField {...rest} select value={value} onChange={(e) => onChange(e.target.value)}>
      <MenuItem value=""><em>—</em></MenuItem>
      {outside && <MenuItem value={value}>{value}{outsideLabel ? ` (${outsideLabel})` : ""}</MenuItem>}
      {options.map((o) => <MenuItem key={o} value={o}>{o}</MenuItem>)}
    </TextField>
  );
};

export default FieldInput;
