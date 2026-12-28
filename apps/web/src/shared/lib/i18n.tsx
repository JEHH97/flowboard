"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

export type Locale = "en" | "es";

const ES: Record<string, string> = {
  "Your boards": "Tus tableros",
  Boards: "Tableros",
  "New board": "Nuevo tablero",
  "Sign out": "Cerrar sesión",
  "No board": "Sin tablero",
  Live: "En vivo",
  Connecting: "Conectando",
  Activity: "Actividad",
  Archived: "Archivados",
  Automations: "Automatizaciones",
  Share: "Compartir",
  Members: "Miembros",
  "Toggle color theme": "Cambiar tema",
  cards: "tarjetas",
  "due today": "vencen hoy",
  overdue: "vencidas",
  "Search cards…": "Buscar tarjetas…",
  "Search cards": "Buscar tarjetas",
  "All labels": "Todas las etiquetas",
  Everyone: "Todos",
  Overdue: "Vencidas",
  Clear: "Limpiar",
  "Dragging pauses while filters are on.":
    "El arrastre se pausa con filtros activos.",
  "A little progress adds up. Keep the momentum going.":
    "Un poco de progreso suma. Sigue avanzando.",
  "Rename board": "Renombrar tablero",
  "Delete board": "Eliminar tablero",
  "No boards yet": "Aún no hay tableros",
  "Create your first board and give your work a place to flow.":
    "Crea tu primer tablero y dale a tu trabajo un lugar para fluir.",
  "Create a board": "Crear un tablero",
  Notifications: "Notificaciones",
  "My tasks": "Mis tareas",
  Templates: "Plantillas",
  Views: "Vistas",
  Calendar: "Calendario",
  Table: "Tabla",
  Timeline: "Cronograma",
  Swimlanes: "Carriles",
  Board: "Tablero",
  Search: "Buscar",
  "Command palette": "Paleta de comandos",
  "Mark all read": "Marcar todo leído",
  "No notifications": "Sin notificaciones",
  "Nothing assigned or mentioned yet": "Nada asignado ni mencionado aún",
  Close: "Cerrar",
  Save: "Guardar",
  "Save changes": "Guardar cambios",
  Saving: "Guardando",
  "Saving…": "Guardando…",
  Title: "Título",
  Description: "Descripción",
  Checklist: "Lista de verificación",
  Comments: "Comentarios",
  "Edit card": "Editar tarjeta",
  "View card": "Ver tarjeta",
  "Archive card": "Archivar tarjeta",
  Priority: "Prioridad",
  "Start date": "Fecha de inicio",
  "Due date": "Fecha de vencimiento",
  Assignee: "Asignado",
  Labels: "Etiquetas",
  Unassigned: "Sin asignar",
  None: "Ninguna",
  Low: "Baja",
  Medium: "Media",
  High: "Alta",
  Urgent: "Urgente",
  "Due today": "Vence hoy",
  "Due tomorrow": "Vence mañana",
  "Getting started": "Primeros pasos",
  "Create a card": "Crea una tarjeta",
  "Invite a teammate": "Invita a alguien",
  "Try a template": "Prueba una plantilla",
  "Set a due date": "Pon una fecha",
  Dismiss: "Descartar",
  Language: "Idioma",
  English: "Inglés",
  Spanish: "Español",
  "Welcome back": "Bienvenido de nuevo",
  "Create account": "Crear cuenta",
  "Sign in": "Iniciar sesión",
  "Try the live demo": "Probar la demo en vivo",
  Email: "Correo",
  Password: "Contraseña",
  "Display name": "Nombre visible",
  "Board name": "Nombre del tablero",
  Cancel: "Cancelar",
  Create: "Crear",
  Delete: "Eliminar",
  Restore: "Restaurar",
  "Archived items": "Elementos archivados",
  "Load earlier activity": "Cargar actividad anterior",
  "No activity yet": "Aún no hay actividad",
  "Add a comment": "Añade un comentario",
  Comment: "Comentar",
  "Add item": "Añadir elemento",
  "All done": "Todo listo",
  "Save as template": "Guardar como plantilla",
  "Card templates": "Plantillas de tarjeta",
  "Checklist templates": "Plantillas de checklist",
  "Export board": "Exportar tablero",
  "Import board": "Importar tablero",
  "API & webhooks": "API y webhooks",
  Analytics: "Analítica",
  "Custom fields": "Campos personalizados",
  "New field name": "Nombre del campo nuevo",
  "Add field": "Añadir campo",
  Dependencies: "Dependencias",
  "Blocked by": "Bloqueada por",
  "No blockers": "Sin bloqueos",
  "Choose a blocker card": "Elige una tarjeta bloqueante",
  Add: "Añadir",
  Attachments: "Adjuntos",
  "No file attachments": "Sin archivos adjuntos",
  "Upload file": "Subir archivo",
  Blocked: "Bloqueada",
  "Cards with start or due dates appear here.":
    "Las tarjetas con fecha de inicio o vencimiento aparecen aquí.",
  "Activity this week": "Actividad esta semana",
  "By column": "Por columna",
  "By assignee": "Por asignado",
  "By label": "Por etiqueta",
  "Any value": "Cualquier valor",
  Settings: "Ajustes",
  "Export / import": "Exportar / importar",
  Ownership: "Propiedad",
  "Transfer ownership": "Transferir propiedad",
  Accept: "Aceptar",
  "WIP limit": "Límite WIP",
  "Over WIP limit": "Sobre el límite WIP",
  "Load more": "Cargar más",
  Showing: "Mostrando",
  of: "de",
  "Changes save automatically": "Los cambios se guardan automáticamente",
  "Template saved": "Plantilla guardada",
  "Could not save template": "No se pudo guardar la plantilla",
  "Save board as template": "Guardar tablero como plantilla",
  "Columns, labels and automations are saved. Members, comments and assignees never are.":
    "Se guardan columnas, etiquetas y automatizaciones. Nunca se guardan miembros, comentarios ni asignados.",
  "Include cards": "Incluir tarjetas",
  "Share with board": "Compartir con el tablero",
  "Save template": "Guardar plantilla",
  "Import template JSON": "Importar plantilla en JSON",
  "Create board": "Crear tablero",
  "Add card": "Añadir tarjeta",
  "Apply checklist": "Aplicar lista de verificación",
  "No saved templates yet.": "Aún no hay plantillas guardadas.",
  "API tokens": "Tokens de API",
  "Personal tokens for /api/v1. Shown once; revoke any time.":
    "Tokens personales para /api/v1. Se muestran una sola vez; revócalos cuando quieras.",
  "Token name": "Nombre del token",
  "Signed HTTPS POSTs for board activity. Private addresses are blocked.":
    "POST HTTPS firmados para la actividad del tablero. Las direcciones privadas están bloqueadas.",
  "Card buttons": "Botones de tarjeta",
  "e.g. Mark urgent": "p. ej., Marcar como urgente",
  "Export and import": "Exportar e importar",
  "Your data is yours: export the whole board as versioned JSON, cards as CSV, or import a Flowboard or Trello JSON file.":
    "Tus datos son tuyos: exporta todo el tablero como JSON con versión, las tarjetas como CSV, o importa un archivo JSON de Flowboard o Trello.",
  "Export board JSON": "Exportar tablero en JSON",
  "Export cards CSV": "Exportar tarjetas en CSV",
  "Import Flowboard or Trello JSON": "Importar JSON de Flowboard o Trello",
  "Importing…": "Importando…",
  Cards: "Tarjetas",
  Month: "Mes",
  Week: "Semana",
  Today: "Hoy",
  "Drag a card to another day to change its due date. Cards without a due date stay in Board and Table views.":
    "Arrastra una tarjeta a otro día para cambiar su fecha de vencimiento. Las tarjetas sin fecha de vencimiento se quedan en las vistas Tablero y Tabla.",
  Card: "Tarjeta",
  Column: "Columna",
  "Search all boards": "Buscar en todos los tableros",
  "No results": "Sin resultados",
  Links: "Enlaces",
  "Title (optional)": "Título (opcional)",
  none: "Ninguna",
  low: "Baja",
  medium: "Media",
  high: "Alta",
  urgent: "Urgente",
};

interface I18nValue {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  t: (text: string) => string;
  formatDate: (date: Date, options?: Intl.DateTimeFormatOptions) => string;
}

const I18nContext = createContext<I18nValue>({
  locale: "en",
  setLocale: () => undefined,
  t: (text) => text,
  formatDate: (date) => date.toLocaleDateString(),
});

export function I18nProvider({
  children,
  initialLocale,
  onLocaleChange,
}: {
  children: ReactNode;
  initialLocale?: Locale;
  onLocaleChange?: (locale: Locale) => void;
}) {
  const [locale, setLocaleState] = useState<Locale>(() => {
    if (initialLocale) return initialLocale;
    if (typeof window === "undefined") return "en";
    const stored = window.localStorage.getItem("flowboard-locale");
    if (stored === "es" || stored === "en") return stored;
    return window.navigator.language.toLowerCase().startsWith("es")
      ? "es"
      : "en";
  });
  useEffect(() => {
    if (initialLocale) setLocaleState(initialLocale);
  }, [initialLocale]);
  useEffect(() => {
    document.documentElement.lang = locale;
    window.localStorage.setItem("flowboard-locale", locale);
  }, [locale]);
  const setLocale = useCallback(
    (next: Locale) => {
      setLocaleState(next);
      onLocaleChange?.(next);
    },
    [onLocaleChange],
  );
  const value = useMemo<I18nValue>(
    () => ({
      locale,
      setLocale,
      t: (text) => (locale === "es" ? (ES[text] ?? text) : text),
      formatDate: (date, options) =>
        date.toLocaleDateString(locale === "es" ? "es-MX" : "en-US", options),
    }),
    [locale, setLocale],
  );
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n() {
  return useContext(I18nContext);
}
