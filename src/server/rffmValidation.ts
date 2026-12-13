export type RffmParams = {
  temporada: string;
  competicion: string;
  grupo: string;
  tipojuego: string;
};

export function validateRffmParams(params: RffmParams): string | null {
  if (!/^\d{1,3}$/.test(params.temporada)) return "Parámetro temporada no válido.";
  if (!/^\d{1,12}$/.test(params.competicion)) return "Parámetro competicion no válido.";
  if (!/^\d{1,12}$/.test(params.grupo)) return "Parámetro grupo no válido.";
  if (!/^[123]$/.test(params.tipojuego)) return "Parámetro tipojuego no válido.";
  return null;
}

export function validateRffmJornada(value: string): string | null {
  if (!/^\d{1,2}$/.test(value) || Number(value) < 1 || Number(value) > 60) {
    return "Parámetro jornada no válido.";
  }
  return null;
}

export function validateRffmActaCode(value: string): string | null {
  if (!/^[a-zA-Z0-9_-]{1,40}$/.test(value)) return "Parámetro codacta no válido.";
  return null;
}

export function validateRffmTeamName(value: string): string | null {
  if (value.length > 80) return "Parámetro teamName supera el máximo de 80 caracteres.";
  return null;
}

export function validateRffmCalendarUrl(value: string): string | null {
  if (value.length > 2048) return "La URL del calendario supera el máximo de 2048 caracteres.";
  return null;
}

export function validateRffmMatchDuration(value: unknown): string | null {
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(num) || num < 30 || num > 120) {
    return "La duración reglamentaria debe ser un número entero entre 30 y 120 minutos.";
  }
  return null;
}

export function validateRffmTeamCode(value: string): string | null {
  if (!value) return null;
  if (!/^[a-zA-Z0-9_-]{1,32}$/.test(value)) {
    return "Parámetro teamCodequipo no válido.";
  }
  return null;
}

export function validateRffmCodactasBatch(list: unknown, maxItems = 40): string | null {
  if (!Array.isArray(list) || list.length === 0) {
    return "Debe indicarse al menos un código de acta válido.";
  }
  if (list.length > maxItems) {
    return `La consulta supera el máximo de ${maxItems} actas por lote.`;
  }
  for (const item of list) {
    const code = typeof item === "string" ? item.trim() : "";
    const err = validateRffmActaCode(code);
    if (err) return err;
  }
  return null;
}

export function validateRffmOptionalNumericId(value: string, label: string): string | null {
  if (!value) return null;
  if (!/^\d{1,12}$/.test(value)) {
    return `Parámetro ${label} no válido.`;
  }
  return null;
}
