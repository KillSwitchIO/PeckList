// PeckList's own icons, drawn here as SVG so they share one look and follow the theme:
// a 24 x 24 grid, 1.75 strokes with round ends and joins, no fills, `currentColor` (so they take
// the text or accent color of where they sit). Add new icons in this style; keep them simple.

import { SvgIcon, type SvgIconProps } from '@mui/material';
import { useId, type ReactNode } from 'react';

const STROKE = 1.75;

function PeckIcon({ children, ...props }: SvgIconProps & { children: ReactNode }) {
  return (
    <SvgIcon {...props}>
      <g
        fill="none"
        stroke="currentColor"
        strokeWidth={STROKE}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {children}
      </g>
    </SvgIcon>
  );
}

/** Today: a sun. */
export function SunIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 3v1.5M12 19.5V21M3 12h1.5M19.5 12H21M5.6 5.6l1.1 1.1M17.3 17.3l1.1 1.1M5.6 18.4l1.1-1.1M17.3 6.7l1.1-1.1" />
    </PeckIcon>
  );
}

/** Tomorrow: the sun coming up over the horizon. */
export function SunriseIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path d="M7.5 16a4.5 4.5 0 0 1 9 0" />
      <path d="M3 19.5h18" />
      <path d="M12 5v3M4.9 10.4l1.5 1.1M19.1 10.4l-1.5 1.1M9.5 6.5 12 4l2.5 2.5" />
    </PeckIcon>
  );
}

/**
 * A plain calendar page: a rounded square with a header line. `badge` ("+7") is drawn centered
 * in the body below the line.
 */
export function CalendarIcon({ badge, ...props }: SvgIconProps & { badge?: string }) {
  return (
    <PeckIcon {...props}>
      <rect x="4" y="5" width="16" height="15" rx="3" />
      <path d="M4 9.5h16" />
      {badge && (
        <text
          x="12"
          y="14.9"
          textAnchor="middle"
          dominantBaseline="central"
          fill="currentColor"
          stroke="none"
          fontSize={badge.length > 2 ? 6.5 : 7.5}
          fontWeight={800}
          fontFamily="system-ui, sans-serif"
        >
          {badge}
        </text>
      )}
    </PeckIcon>
  );
}

/** The calendar's Month view: a page of weeks. */
export function MonthViewIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <rect x="4" y="4" width="16" height="16" rx="3" />
      <path d="M4 9.33h16M4 14.67h16M9.33 4v16M14.67 4v16" />
    </PeckIcon>
  );
}

/** The calendar's Days view: days side by side. */
export function DaysViewIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <rect x="4" y="4" width="16" height="16" rx="3" />
      <path d="M9.33 4v16M14.67 4v16" />
    </PeckIcon>
  );
}

/** The calendar's Year view: small months. */
export function YearViewIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <rect x="4" y="4" width="6.5" height="6.5" rx="1.5" />
      <rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5" />
      <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5" />
      <rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5" />
    </PeckIcon>
  );
}

/**
 * Next month: a calendar page with a circled right arrow in its lower right corner. The page is
 * cut away around the circle so the arrow reads cleanly at small sizes.
 */
export function CalendarNextIcon(props: SvgIconProps) {
  const mask = `punch-calendar-next-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  return (
    <PeckIcon {...props}>
      <defs>
        <mask id={mask}>
          <rect width="24" height="24" fill="white" stroke="none" />
          <circle cx="18" cy="18" r="5.75" fill="black" stroke="none" />
        </mask>
      </defs>
      <g mask={`url(#${mask})`}>
        <rect x="3" y="4" width="16" height="15" rx="3" />
        <path d="M3 8.5h16" />
      </g>
      <circle cx="18" cy="18" r="4.25" />
      <path d="M16 18h4M18.4 16.3 20 18l-1.6 1.7" />
    </PeckIcon>
  );
}

// Text formatting, for the notes toolbar.

/** Bold: a heavy B. */
export function BoldIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path
        strokeWidth={2.4}
        d="M7.5 5H13a3.5 3.5 0 0 1 0 7H7.5zM7.5 12H14a3.5 3.5 0 0 1 0 7H7.5z"
      />
    </PeckIcon>
  );
}

/** Italic: a slanted stem between two serifs. */
export function ItalicIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path d="M10.5 5H17M7 19h6.5M14 5l-4 14" />
    </PeckIcon>
  );
}

/** Strikethrough: an S crossed by a line. */
export function StrikeIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path d="M4 12h16" />
      <path d="M16.5 7.5C16 6 14.4 5 12 5 9.4 5 7.6 6.3 7.6 8.2c0 1.4.9 2.3 2.4 2.9" />
      <path d="M15.6 14.4c.6.5.9 1.1.9 1.9 0 1.6-1.9 2.7-4.5 2.7-2.5 0-4.2-.9-4.8-2.5" />
    </PeckIcon>
  );
}

/** Inline code: angle brackets. */
export function CodeIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path d="M9 7l-5 5 5 5M15 7l5 5-5 5" />
    </PeckIcon>
  );
}

/** Heading: an H. */
export function HeadingIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path d="M6.5 5v14M17.5 5v14M6.5 12h11" />
    </PeckIcon>
  );
}

/** Bulleted list: three dots and three lines. */
export function BulletListIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path d="M10 6.5h10M10 12h10M10 17.5h10" />
      <path strokeWidth={2.6} d="M5 6.5h.01M5 12h.01M5 17.5h.01" />
    </PeckIcon>
  );
}

/** Checklist: a ticked box and an empty one, each with a line. */
export function ChecklistIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <rect x="3.5" y="4" width="6" height="6" rx="1.5" />
      <path d="M5 7.1l1.2 1.2 2-2.3" />
      <rect x="3.5" y="14" width="6" height="6" rx="1.5" />
      <path d="M13 7h7M13 17h7" />
    </PeckIcon>
  );
}

/**
 * Every line a checkbox: three lines, each with its own small box. Set apart from the checklist
 * button (two bigger boxes, one ticked), which makes a checklist of the current line only.
 */
export function AllLinesChecklistIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <rect x="3.5" y="3.75" width="4.5" height="4.5" rx="1.2" />
      <rect x="3.5" y="9.75" width="4.5" height="4.5" rx="1.2" />
      <rect x="3.5" y="15.75" width="4.5" height="4.5" rx="1.2" />
      <path d="M11.5 6h9M11.5 12h9M11.5 18h6" />
    </PeckIcon>
  );
}

/** Plain lines: three text lines, no boxes (a checklist turned back into lines). */
export function NotesLinesIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path d="M4 6.5h16M4 12h16M4 17.5h10" />
    </PeckIcon>
  );
}

/** Link: two chain links. */
export function LinkIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path d="M10 13.5a4 4 0 0 0 5.7.4l2.9-2.9a4 4 0 0 0-5.7-5.7l-1.1 1.1" />
      <path d="M14 10.5a4 4 0 0 0-5.7-.4l-2.9 2.9a4 4 0 0 0 5.7 5.7l1.1-1.1" />
    </PeckIcon>
  );
}

// Panels and pickers.

/** Full screen: arrows out to two corners. */
export function ExpandIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path d="M14 4h6v6M20 4l-6.5 6.5M10 20H4v-6M4 20l6.5-6.5" />
    </PeckIcon>
  );
}

/** Leave full screen: arrows in from two corners. */
export function CollapseIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path d="M20 4l-6 6M14 5v5h5M4 20l6-6M10 19v-5H5" />
    </PeckIcon>
  );
}

/** Priority: a flag on a pole. `filled` fills the cloth (a priority is set). */
export function FlagIcon({ filled = false, ...props }: SvgIconProps & { filled?: boolean }) {
  return (
    <PeckIcon {...props}>
      <path d="M5.5 21V4" />
      <path
        d="M5.5 4.5c2.8-1.6 5.2 1.6 8 0s4.2-.9 5 -.4v8.6c-.8-.5-2.2-1.2-5 .4s-5.2-1.6-8 0"
        {...(filled ? { fill: 'currentColor' } : {})}
      />
    </PeckIcon>
  );
}

/** A small chevron pointing up (a menu that opens upward). */
export function ChevronUpIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path d="M7 14.5l5-5 5 5" />
    </PeckIcon>
  );
}

/** A check mark (the chosen item in a menu). */
export function CheckIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path d="M5 12.5l4.5 4.5L19 7.5" />
    </PeckIcon>
  );
}

/** Mess Drawer: an inbox tray. */
export function TrayIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path d="M4 13.5l2.1-6.6A2.5 2.5 0 0 1 8.5 5h7a2.5 2.5 0 0 1 2.4 1.9l2.1 6.6V17a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z" />
      <path d="M4 13.5h4.2l1.3 2h5l1.3-2H20" />
    </PeckIcon>
  );
}

/** Add: a plus. */
export function PlusIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path strokeWidth={2.25} d="M12 5v14M5 12h14" />
    </PeckIcon>
  );
}

/** Remove or close: an x. */
export function CloseIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path strokeWidth={2.25} d="M6.5 6.5l11 11M17.5 6.5l-11 11" />
    </PeckIcon>
  );
}

/** Won't do: a circle struck through. */
export function WontDoIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <circle cx="12" cy="12" r="8" />
      <path d="M6.4 6.4l11.2 11.2" />
    </PeckIcon>
  );
}

/** Reopen: an arrow turning back. */
export function ReopenIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3L4.5 9" />
      <path d="M4.5 4.5V9H9" />
    </PeckIcon>
  );
}

/** Progress: a ring with a filled quarter. */
export function ProgressIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <circle cx="12" cy="12" r="8" />
      <path d="M12 4a8 8 0 0 1 8 8h-8z" fill="currentColor" />
    </PeckIcon>
  );
}

/** Back: a chevron pointing left. */
export function ChevronLeftIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path d="M14.5 7l-5 5 5 5" />
    </PeckIcon>
  );
}

/** Complete on a date: a calendar page with a check. */
export function CalendarCheckIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <rect x="4" y="5" width="16" height="15" rx="3" />
      <path d="M4 9.5h16M9 14.5l2 2 4-4" />
    </PeckIcon>
  );
}

/** Connected calendars (PL-134): a calendar page with two arrows going round, both ways. */
export function CalendarSyncIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path d="M13 20H7a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3v3M4 9.5h16" />
      <path d="M15 16.5a3 3 0 0 1 5.2-1.6M21 18a3 3 0 0 1-5.2 1.6" />
      <path d="M20.5 13v2h-2M15.5 21.5v-2h2" />
    </PeckIcon>
  );
}

/** Numbered list: 1 2 3 beside three lines. */
export function NumberedListIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path d="M10 6.5h10M10 12h10M10 17.5h10" />
      <g
        fill="currentColor"
        stroke="none"
        fontSize={6.5}
        fontWeight={800}
        fontFamily="system-ui, sans-serif"
        textAnchor="middle"
      >
        <text x="5" y="8.8">
          1
        </text>
        <text x="5" y="14.3">
          2
        </text>
        <text x="5" y="19.8">
          3
        </text>
      </g>
    </PeckIcon>
  );
}

/** Quote: two quotation marks. */
export function QuoteIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path d="M5 17.5c2.4-1 3.5-3.1 3.5-6.2V7H5v4.3h3.5M14 17.5c2.4-1 3.5-3.1 3.5-6.2V7H14v4.3h3.5" />
    </PeckIcon>
  );
}

/** Divider: a line between two faint ones. */
export function DividerIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path d="M4 12h16" />
      <path d="M7 6.5h10M7 17.5h10" strokeOpacity={0.45} />
    </PeckIcon>
  );
}

/** Shown: an open eye. */
export function EyeIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" />
      <circle cx="12" cy="12" r="3" />
    </PeckIcon>
  );
}

/** Hidden: an eye struck through. */
export function EyeOffIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path d="M9.9 5.8A9.6 9.6 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-2.6 3.4M6.6 6.6C3.9 8.3 2.5 12 2.5 12S6 18.5 12 18.5c1.9 0 3.5-.6 4.9-1.4" />
      <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2M4 4l16 16" />
    </PeckIcon>
  );
}

/** Drag to reorder: two columns of dots. */
export function DragHandleIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path strokeWidth={2.6} d="M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01" />
    </PeckIcon>
  );
}

/** A small chevron pointing down (a group that is open). */
export function ChevronDownIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path d="M7 9.5l5 5 5-5" />
    </PeckIcon>
  );
}

/** A small chevron pointing right (a group that is closed). */
export function ChevronRightIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path d="M9.5 7l5 5-5 5" />
    </PeckIcon>
  );
}

/** A saved filter: a funnel. */
export function FilterIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path d="M4 5.5h16l-6.2 7.3v5.4l-3.6 1.8v-7.2z" />
    </PeckIcon>
  );
}

/** Templates: a page laid out ahead, a header band and a side column. */
export function TemplateIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <rect x="4.5" y="4.5" width="15" height="15" rx="2" />
      <path d="M4.5 9.5h15" />
      <path d="M9.5 9.5v10" />
    </PeckIcon>
  );
}

/** Sort and group: rows getting shorter beside an up-and-down arrow. */
export function SortGroupIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path d="M4 6.5h9M4 12h6.5M4 17.5h4" />
      <path d="M17.5 5v14M14.5 16l3 3 3-3M14.5 8l3-3 3 3" />
    </PeckIcon>
  );
}

/** Edit: a pencil. */
export function EditIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path d="M14.5 5.5l4 4M4.5 19.5l1-4.5L16 4.5a1.4 1.4 0 0 1 2 0l1.5 1.5a1.4 1.4 0 0 1 0 2L9 18.5z" />
    </PeckIcon>
  );
}

/** Delete: a bin. */
export function DeleteIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path d="M4.5 7h15M10 7V5h4v2M6.5 7l.8 11.2A2 2 0 0 0 9.3 20h5.4a2 2 0 0 0 2-1.8L17.5 7M10 11v5M14 11v5" />
    </PeckIcon>
  );
}

/** More actions: three dots. */
export function MoreIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path strokeWidth={2.8} d="M6 12h.01M12 12h.01M18 12h.01" />
    </PeckIcon>
  );
}

/** Pin to the top of the sidebar: a pushpin. `filled` when pinned. */
export function PinIcon({ filled = false, ...props }: SvgIconProps & { filled?: boolean }) {
  return (
    <PeckIcon {...props}>
      <path d="M9 4.5h6l-1 5 3 3v1.5H7V12.5l3-3z" {...(filled ? { fill: 'currentColor' } : {})} />
      <path d="M12 14v6" />
    </PeckIcon>
  );
}

/**
 * The phone's bottom bar: a phone with its bar along the bottom. On the bar (`tab` given), the bar
 * is filled and the phone shows which tab it is.
 */
export function BottomBarIcon({ tab, ...props }: SvgIconProps & { tab?: number | undefined }) {
  return (
    <PeckIcon {...props}>
      <rect x="6" y="2.5" width="12" height="19" rx="2.5" />
      {tab === undefined ? (
        <path d="M6 17h12" />
      ) : (
        <>
          <path d="M6 17h12v2a2.5 2.5 0 0 1-2.5 2.5h-7A2.5 2.5 0 0 1 6 19z" fill="currentColor" />
          <text
            x="12"
            y="13.25"
            textAnchor="middle"
            fontSize="8"
            fontWeight="700"
            fill="currentColor"
            stroke="none"
          >
            {tab}
          </text>
        </>
      )}
    </PeckIcon>
  );
}

/** Unpin: a pushpin struck through. */
export function PinOffIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path d="M9 4.5h6l-1 5 3 3v1.5H7V12.5l3-3z" />
      <path d="M12 14v6M4 4l16 16" />
    </PeckIcon>
  );
}

/** Due: an hourglass (a deadline; the flag means priority). */
export function DueIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path d="M7 3.5h10M7 20.5h10" />
      <path d="M8 3.5v2c0 2.6 4 4.2 4 6.5 0-2.3 4-3.9 4-6.5v-2M8 20.5v-2c0-2.6 4-4.2 4-6.5 0 2.3 4 3.9 4 6.5v2" />
    </PeckIcon>
  );
}

/** Synced: a cloud with a check. */
export function CloudDoneIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path d="M7 18.5a4.5 4.5 0 0 1-.6-8.96A6 6 0 0 1 18 9.5a4.5 4.5 0 0 1-.5 9z" />
      <path d="M9.5 13.8l1.8 1.7 3.4-3.5" />
    </PeckIcon>
  );
}

/** Syncing: a cloud with arrows going round. */
export function CloudSyncIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path d="M7 18.5a4.5 4.5 0 0 1-.6-8.96A6 6 0 0 1 18 9.5a4.5 4.5 0 0 1-.5 9z" />
      <path d="M9.6 13.6a2.5 2.5 0 0 1 4.3-1.3M14.4 14.6a2.5 2.5 0 0 1-4.3 1.3M13.9 10.9v1.4h-1.4M10.1 17.1v-1.4h1.4" />
    </PeckIcon>
  );
}

/** Refresh: an arrow going round (pull to refresh). */
export function RefreshIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path d="M19 12a7 7 0 1 1-2.05-4.95" />
      <path d="M17.5 3.8v3.7h-3.7" />
    </PeckIcon>
  );
}

/** Offline: a cloud struck through. */
export function CloudOffIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path d="M9.2 6.2A6 6 0 0 1 18 9.5a4.5 4.5 0 0 1 2 8M16.5 18.5H7a4.5 4.5 0 0 1-1.4-8.78" />
      <path d="M3.5 3.5l17 17" />
    </PeckIcon>
  );
}

/** A sync problem: a cloud with an exclamation mark. */
export function CloudAlertIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path d="M7 18.5a4.5 4.5 0 0 1-.6-8.96A6 6 0 0 1 18 9.5a4.5 4.5 0 0 1-.5 9z" />
      <path d="M12 11v3" />
      <path d="M12 16.2v.1" />
    </PeckIcon>
  );
}

/** An account: a person. */
export function AccountIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <circle cx="12" cy="8.5" r="3.5" />
      <path d="M5 19.5a7 7 0 0 1 14 0" />
    </PeckIcon>
  );
}

/** Friends: two people. */
export function PeopleIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <circle cx="9" cy="8.5" r="3" />
      <path d="M3.5 19a5.5 5.5 0 0 1 11 0" />
      <circle cx="16.5" cy="9.5" r="2.5" />
      <path d="M15.5 14.1a4.5 4.5 0 0 1 5 4.4" />
    </PeckIcon>
  );
}

/** Share: a person with a plus. */
export function ShareIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <circle cx="10" cy="8.5" r="3.5" />
      <path d="M3.5 19.5a6.5 6.5 0 0 1 11.2-4.5" />
      <path d="M18.5 14v6M15.5 17h6" />
    </PeckIcon>
  );
}

/** Copy: two sheets. */
export function CopyIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <rect x="8.5" y="8.5" width="11" height="11" rx="2" />
      <path d="M15.5 8.5V6a1.5 1.5 0 0 0-1.5-1.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2.5" />
    </PeckIcon>
  );
}

/** Assigned to me: a person with a check. */
export function AssignedIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <circle cx="10" cy="8.5" r="3.5" />
      <path d="M3.5 19.5a6.5 6.5 0 0 1 10.6-5" />
      <path d="M15.5 17.5l2 2 3.5-4" />
    </PeckIcon>
  );
}

/** A QR code: three finder squares and a few modules. */
export function QrIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <rect x="4" y="4" width="6" height="6" rx="1" />
      <rect x="14" y="4" width="6" height="6" rx="1" />
      <rect x="4" y="14" width="6" height="6" rx="1" />
      <path d="M14 14h2.5v2.5M20 14v.01M14 20h.01M17.5 20H20v-3" />
    </PeckIcon>
  );
}

/** Admin: a shield with a check. */
export function ShieldIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path d="M12 3.5 5 6.2v5.3c0 4.3 2.9 7.8 7 9 4.1-1.2 7-4.7 7-9V6.2Z" />
      <path d="m9 12 2.2 2.2L15.2 10" />
    </PeckIcon>
  );
}

/** Appearance: a painter's palette. */
export function PaletteIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path d="M12 3.5a8.5 8.5 0 1 0 0 17c1.4 0 2-.9 2-1.8 0-1.2-1-1.6-1-2.7 0-.9.8-1.5 1.7-1.5h2.1c1.9 0 3.7-1.2 3.7-3.7 0-4-3.9-7.3-8.5-7.3Z" />
      <path d="M7.5 12h.01M9.5 8h.01M14.5 8h.01" />
    </PeckIcon>
  );
}

/** Notifications: a bell. */
export function BellIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path d="M6 10a6 6 0 0 1 12 0c0 5 2 6.5 2 6.5H4S6 15 6 10Z" />
      <path d="M10 20a2.2 2.2 0 0 0 4 0" />
    </PeckIcon>
  );
}

/** Your data: a stack of disks. */
export function DataIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <ellipse cx="12" cy="6" rx="7.5" ry="3" />
      <path d="M4.5 6v12c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3V6M4.5 12c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3" />
    </PeckIcon>
  );
}

/** General settings: two sliders. */
export function SlidersIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path d="M4 7h9M17 7h3M4 17h3M11 17h9" />
      <circle cx="15" cy="7" r="2" />
      <circle cx="9" cy="17" r="2" />
    </PeckIcon>
  );
}

/** Email: an envelope. */
export function MailIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <rect x="3.5" y="5.5" width="17" height="13" rx="2.5" />
      <path d="m4 7.5 8 6 8-6" />
    </PeckIcon>
  );
}

/** Backups: an archive box. */
export function ArchiveIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <rect x="3.5" y="4.5" width="17" height="5" rx="1.5" />
      <path d="M5 9.5V18a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 18V9.5M10 13.5h4" />
    </PeckIcon>
  );
}

/** Stats: three bars. */
export function ChartIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path d="M5 20v-9M12 20V5M19 20v-6" />
    </PeckIcon>
  );
}

/** Sign-in: a key. */
export function KeyIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <circle cx="8" cy="15.5" r="4" />
      <path d="m11 12.5 8.5-8.5M15.5 8l2.5 2.5" />
    </PeckIcon>
  );
}

/** About: an i in a circle. */
export function InfoIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 11v5.5M12 7.6v.1" />
    </PeckIcon>
  );
}

/** Supporting the project: a heart. */
export function HeartIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path d="M12 20.5 4.6 13a4.6 4.6 0 0 1 6.5-6.5l.9.9.9-.9a4.6 4.6 0 0 1 6.5 6.5z" />
    </PeckIcon>
  );
}

/** Call: a phone handset. */
export function PhoneIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path d="M6.6 3.5h2.6l1.4 4-2 1.3a11 11 0 0 0 6.6 6.6l1.3-2 4 1.4v2.6a2 2 0 0 1-2.2 2A16.5 16.5 0 0 1 4.6 5.7a2 2 0 0 1 2-2.2z" />
    </PeckIcon>
  );
}

/** Text message: a speech bubble with lines. */
export function MessageIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path d="M5.5 4.5h13a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H10l-4.5 3.5v-3.5a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2z" />
      <path d="M8 9h8M8 12h5" />
    </PeckIcon>
  );
}

/** A place on a map: a pin. */
export function MapPinIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path d="M12 20.5s6.5-5.6 6.5-11a6.5 6.5 0 0 0-13 0c0 5.4 6.5 11 6.5 11z" />
      <circle cx="12" cy="9.5" r="2.25" />
    </PeckIcon>
  );
}

/** Open elsewhere: a box with an arrow out of it. */
export function OpenOutsideIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path d="M13.5 4.5h6v6M19.5 4.5l-8 8" />
      <path d="M17.5 13.5v4a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2h4" />
    </PeckIcon>
  );
}

// The calendar Sync Manager (PL-134).

/** Waiting for the next sync: a clock. */
export function ClockIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </PeckIcon>
  );
}

/** Needs attention: a warning triangle. */
export function AlertIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path d="M10.3 4.3 3 17a2 2 0 0 0 1.7 3h14.6a2 2 0 0 0 1.7-3L13.7 4.3a2 2 0 0 0-3.4 0z" />
      <path d="M12 9.5v4" />
      <path d="M12 16.7v.1" />
    </PeckIcon>
  );
}

/** The sync history: a clock with an arrow going back round it. */
export function HistoryIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3L4.5 9" />
      <path d="M4.5 4.5V9H9" />
      <path d="M12 8v4l2.5 1.5" />
    </PeckIcon>
  );
}

/** Pause a calendar's sync: two bars. */
export function PauseIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path d="M9 6v12M15 6v12" />
    </PeckIcon>
  );
}

/** Resume a calendar's sync: a play triangle. */
export function PlayIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path d="M8 5.5v13l10-6.5z" />
    </PeckIcon>
  );
}

/** Search: a magnifying glass. */
export function SearchIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <circle cx="10.5" cy="10.5" r="6" />
      <path d="m15 15 5 5" />
    </PeckIcon>
  );
}

/** Unpair: a chain link broken in two. */
export function UnlinkIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <path d="m15.5 12.5 3-3a4 4 0 0 0-5.7-5.7l-1.6 1.6" />
      <path d="m8.5 11.5-3 3a4 4 0 0 0 5.7 5.7l1.6-1.6" />
      <path d="M4 4l16 16" />
    </PeckIcon>
  );
}

/** An event only on the calendar: a calendar page with a dot. */
export function CalendarEventIcon(props: SvgIconProps) {
  return (
    <PeckIcon {...props}>
      <rect x="4" y="5" width="16" height="15" rx="2.5" />
      <path d="M4 9.5h16M8.5 3v4M15.5 3v4" />
      <path strokeWidth={2.6} d="M12 14.5h.01" />
    </PeckIcon>
  );
}
