import GroupsRounded from '@mui/icons-material/GroupsRounded';
import SendRounded from '@mui/icons-material/SendRounded';
import {
  Box,
  Button,
  IconButton,
  InputBase,
  Link,
  Menu,
  MenuItem,
  MenuList,
  Paper,
  Typography,
} from '@mui/material';
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useLocation, useSearchParams } from 'react-router';
import { localDateTimeOf, localTimeZone } from '../../core/dates.ts';
import {
  addComment,
  canChangeComment,
  canComment,
  commentsOf,
  deleteComment,
  editComment,
  mentionAt,
  mentionCandidates,
  mentionGroups,
  mentionName,
} from '../../core/comments.ts';
import { commentParagraphs, type Inline } from '../../core/commentText.ts';
import { getEntity } from '../../core/collections.ts';
import type { Comment, Group, Task, User } from '../../core/types.ts';
import { formatWhen } from '../format.ts';
import { Avatar } from '../friends/Avatar.tsx';
import { useToday } from '../hooks/useToday.ts';
import { t } from '../i18n/i18n.ts';
import { MoreIcon } from '../icons/icons.tsx';
import { nativeShell } from '../native/shell.ts';
import { SmartText } from '../smartLinks/SmartText.tsx';
import { useApply, useStoreState, useWorkspace } from '../store/hooks.ts';
import { isEnter } from '../hooks/keys.ts';

function Tokens({ tokens }: { tokens: Inline[] }): ReactNode {
  return tokens.map((token, index) => {
    switch (token.kind) {
      case 'text':
        // Numbers, addresses and emails in it as smart links (PL-146).
        return <SmartText key={index} text={token.text} />;
      case 'break':
        return <br key={index} />;
      case 'bold':
        return (
          <strong key={index}>
            <Tokens tokens={token.children} />
          </strong>
        );
      case 'italic':
        return (
          <em key={index}>
            <Tokens tokens={token.children} />
          </em>
        );
      case 'code':
        return (
          <Box
            key={index}
            component="code"
            sx={{ px: 0.5, borderRadius: 0.5, bgcolor: 'action.hover', fontSize: '0.85em' }}
          >
            {token.text}
          </Box>
        );
      case 'link':
        return (
          <Link key={index} href={token.href} target="_blank" rel="noopener noreferrer">
            {token.text}
          </Link>
        );
      case 'mention':
        return (
          <Box key={index} component="span" sx={{ color: 'primary.main', fontWeight: 500 }}>
            @{token.name}
          </Box>
        );
    }
  });
}

/** A comment's text: its small markdown, never HTML. */
export function CommentBody({ body }: { body: string }) {
  return commentParagraphs(body).map((paragraph, index) => (
    <Typography
      key={index}
      variant="body2"
      sx={{ mt: index === 0 ? 0 : 1, wordBreak: 'break-word' }}
    >
      <Tokens tokens={paragraph} />
    </Typography>
  ));
}

/** A suggestion after an @: a person, or a group, which writes each member who can see the task. */
type MentionChoice =
  { kind: 'person'; person: User } | { kind: 'group'; group: Group; members: User[] };

/** A group's members as they will be written: the first three @names, then how many more. */
function groupNames(members: readonly User[]): string {
  const shown = members.slice(0, 3).map((person) => `@${mentionName(person)}`);
  const more = members.length - shown.length;
  return more > 0 ? `${shown.join(' ')} +${more}` : shown.join(' ');
}

/** How a Reply's focus is taken: every so often, until it has held a few times, or given up. */
const FOCUS_EVERY_MS = 50;
const FOCUS_HELD_BEATS = 3;
const FOCUS_WAIT_MS = 3000;

/**
 * Where a comment is written: a growing text field that posts on Ctrl+Enter (or the send button),
 * suggesting the people on the task, and their groups, after an @.
 */
function Composer({
  initial = '',
  people,
  label,
  submitLabel,
  onSubmit,
  onCancel,
  takeFocus = false,
  onFocused,
}: {
  initial?: string;
  people: User[];
  label: string;
  submitLabel: string;
  onSubmit: (body: string) => void;
  onCancel?: () => void;
  /** Take the focus, with the keyboard up in the Android app (a notification's Reply). */
  takeFocus?: boolean;
  /** Called once it has the focus, or has stopped trying. */
  onFocused?: () => void;
}) {
  const [text, setText] = useState(initial);
  const [caret, setCaret] = useState(initial.length);
  const [pick, setPick] = useState(0);
  const field = useRef<HTMLTextAreaElement>(null);
  const focused = useRef(onFocused);
  useEffect(() => {
    focused.current = onFocused;
  });
  // The sheets opening over each other (the task, then on a phone its comments) each take the
  // focus for themselves as they open: it is taken again until it stays a few beats, as the Add
  // task shortcut's field does (useAddFromAddress). Then the keyboard, as a tap would bring it.
  useEffect(() => {
    if (!takeFocus) return;
    const started = Date.now();
    let held = 0;
    const timer = setInterval(() => {
      const input = field.current;
      if (input && document.activeElement !== input) {
        input.focus();
        held = 0;
      } else if (input) {
        held += 1;
      }
      if (held < FOCUS_HELD_BEATS && Date.now() - started < FOCUS_WAIT_MS) return;
      clearInterval(timer);
      if (input && document.activeElement === input) void nativeShell()?.showKeyboard?.();
      focused.current?.();
    }, FOCUS_EVERY_MS);
    return () => clearInterval(timer);
  }, [takeFocus]);
  const workspace = useWorkspace();
  const typing = mentionAt(text, caret);
  const query = typing?.query.toLowerCase() ?? '';
  // Words of a name, for a query that starts a later one ("gar" finds "Home garden").
  const startsAWord = (name: string) =>
    name
      .toLowerCase()
      .split(/\s+/)
      .some((word) => word.startsWith(query));
  const matches: MentionChoice[] = typing
    ? [
        ...people
          .filter(
            (person) =>
              mentionName(person).toLowerCase().startsWith(query) ||
              person.displayName.toLowerCase().startsWith(query),
          )
          .slice(0, 6)
          .map((person) => ({ kind: 'person' as const, person })),
        ...mentionGroups(workspace, people)
          .filter(({ group }) => startsAWord(group.name))
          .slice(0, 3)
          .map(({ group, members }) => ({ kind: 'group' as const, group, members })),
      ]
    : [];

  const choose = (choice: MentionChoice) => {
    if (!typing) return;
    // A group writes each of its members who can see the task: the server notifies by name.
    const named = choice.kind === 'person' ? [choice.person] : choice.members;
    const name = `${named.map((person) => `@${mentionName(person)}`).join(' ')} `;
    const next = text.slice(0, typing.start) + name + text.slice(caret);
    const at = typing.start + name.length;
    setText(next);
    setCaret(at);
    // Once the new text is in the field. Not if more has been typed by then: the caret is
    // already past it, and moving it back would put the next letters in front of those.
    requestAnimationFrame(() => {
      if (field.current?.value === next) field.current.setSelectionRange(at, at);
    });
  };
  const submit = () => {
    if (!text.trim()) return;
    onSubmit(text);
    setText('');
    setCaret(0);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (matches.length > 0) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        setPick(
          (current) =>
            (current + (event.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length,
        );
        return;
      }
      if (isEnter(event) || event.key === 'Tab') {
        event.preventDefault();
        choose(matches[Math.min(pick, matches.length - 1)]!);
        return;
      }
    }
    if (isEnter(event) && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      submit();
    } else if (event.key === 'Escape' && onCancel) {
      event.stopPropagation();
      onCancel();
    }
  };

  return (
    <Box sx={{ position: 'relative' }}>
      <Box
        sx={{
          display: 'flex',
          alignItems: 'flex-end',
          gap: 0.5,
          px: 1.5,
          py: 0.5,
          borderRadius: 2,
          bgcolor: 'action.hover',
        }}
      >
        <InputBase
          inputRef={field}
          multiline
          maxRows={8}
          fullWidth
          value={text}
          placeholder={label}
          onChange={(event) => {
            setText(event.target.value);
            setCaret(event.target.selectionStart ?? event.target.value.length);
            setPick(0);
          }}
          onSelect={(event) => setCaret((event.target as HTMLTextAreaElement).selectionStart ?? 0)}
          onKeyDown={onKeyDown}
          inputProps={{ 'aria-label': label, maxLength: 20000 }}
          sx={{ py: 0.75, typography: 'body2' }}
          autoFocus={initial !== ''}
        />
        {onCancel && (
          <Button size="small" onClick={onCancel} sx={{ mb: 0.25 }}>
            {t('common.cancel')}
          </Button>
        )}
        <IconButton
          size="small"
          aria-label={submitLabel}
          title={`${submitLabel} (Ctrl+Enter)`}
          disabled={!text.trim()}
          onClick={submit}
          sx={{ mb: 0.25 }}
        >
          <SendRounded fontSize="small" />
        </IconButton>
      </Box>
      {matches.length > 0 && (
        <Paper
          elevation={4}
          sx={{ position: 'absolute', left: 8, bottom: '100%', mb: 0.5, zIndex: 2, minWidth: 200 }}
        >
          <MenuList dense aria-label={t('comments.people')}>
            {matches.map((choice, index) => (
              <MenuItem
                key={choice.kind === 'person' ? choice.person.id : choice.group.id}
                selected={index === Math.min(pick, matches.length - 1)}
                // Keep the focus in the text while choosing with the mouse.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => choose(choice)}
              >
                {choice.kind === 'person' ? (
                  <>
                    <Avatar
                      name={choice.person.displayName}
                      color={choice.person.avatarColor}
                      photo={choice.person.photo}
                      size={20}
                    />
                    <Box component="span" sx={{ ml: 1 }}>
                      {choice.person.displayName}
                    </Box>
                    <Box component="span" sx={{ ml: 1, color: 'text.secondary' }}>
                      @{mentionName(choice.person)}
                    </Box>
                  </>
                ) : (
                  <>
                    <GroupsRounded
                      fontSize="small"
                      sx={{ color: choice.group.color, width: 20, height: 20 }}
                    />
                    <Box component="span" sx={{ ml: 1 }}>
                      {choice.group.name}
                    </Box>
                    <Box component="span" sx={{ ml: 1, color: 'text.secondary' }}>
                      {groupNames(choice.members)}
                    </Box>
                  </>
                )}
              </MenuItem>
            ))}
          </MenuList>
        </Paper>
      )}
    </Box>
  );
}

function CommentRow({ comment, people }: { comment: Comment; people: User[] }) {
  const workspace = useWorkspace();
  const apply = useApply();
  const me = useStoreState((state) => state.context().userId);
  const today = useToday();
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const [editing, setEditing] = useState(false);
  const author = getEntity(workspace, 'users', comment.createdBy);
  const name =
    comment.createdBy === me ? t('comments.you') : (author?.displayName ?? t('comments.someone'));
  const may = canChangeComment(workspace, me, comment);
  const when = formatWhen(localDateTimeOf(comment.createdAt, localTimeZone()), today);

  return (
    <Box
      component="li"
      aria-label={t('comments.by', { name })}
      data-comment-id={comment.id}
      sx={{
        display: 'flex',
        gap: 1.25,
        py: 1,
        borderRadius: 1.5,
        // The comment a notification opened: marked a moment (R-FB-106).
        '&[data-pointed]': {
          animation: 'comment-pointed 2.4s ease-out',
          '@keyframes comment-pointed': {
            from: { backgroundColor: 'var(--mui-palette-action-selected, rgba(127,127,127,0.25))' },
            to: { backgroundColor: 'transparent' },
          },
        },
      }}
    >
      <Avatar
        name={author?.displayName ?? name}
        color={author?.avatarColor ?? '#B8BCC4'}
        photo={author?.photo}
        size={28}
      />
      <Box sx={{ flexGrow: 1, minWidth: 0 }}>
        <Box sx={{ display: 'flex', alignItems: 'baseline', gap: 1 }}>
          <Typography variant="body2" sx={{ fontWeight: 600 }}>
            {name}
          </Typography>
          <Typography variant="caption" color="text.secondary" sx={{ flexGrow: 1 }}>
            {when}
            {comment.editedAt && ` · ${t('comments.edited')}`}
          </Typography>
          {(may.edit || may.delete) && !editing && (
            <IconButton
              size="small"
              aria-label={t('comments.actions', { name })}
              onClick={(event) => setMenu(event.currentTarget)}
              sx={{ my: -0.5 }}
            >
              <MoreIcon fontSize="small" />
            </IconButton>
          )}
        </Box>
        {editing ? (
          <Box sx={{ mt: 0.5 }}>
            <Composer
              initial={comment.body}
              people={people}
              label={t('comments.edit')}
              submitLabel={t('common.save')}
              onCancel={() => setEditing(false)}
              onSubmit={(body) => {
                apply((ctx, ws) => editComment(ctx, ws, comment.id, body));
                setEditing(false);
              }}
            />
          </Box>
        ) : (
          <CommentBody body={comment.body} />
        )}
      </Box>
      <Menu anchorEl={menu} open={menu !== null} onClose={() => setMenu(null)}>
        {may.edit && (
          <MenuItem
            onClick={() => {
              setMenu(null);
              setEditing(true);
            }}
          >
            {t('comments.editAction')}
          </MenuItem>
        )}
        {may.delete && (
          <MenuItem
            sx={{ color: 'error.main' }}
            onClick={() => {
              setMenu(null);
              apply((ctx, ws) => deleteComment(ctx, ws, comment.id), t('undo.commentDeleted'));
            }}
          >
            {t('comments.delete')}
          </MenuItem>
        )}
      </Menu>
    </Box>
  );
}

/** A task's comments, oldest first, and a box to add one (spec: PL-050). */
export function Comments({ task }: { task: Task }) {
  const workspace = useWorkspace();
  const apply = useApply();
  const me = useStoreState((state) => state.context().userId);
  const comments = commentsOf(workspace, task.id);
  const allowed = canComment(workspace, me, task);
  // A notification's Reply (or a tap on it) opens the comments scrolled to its comment (R-FB-106).
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const pointed = params.get('comment');
  // Reply (`reply=1`): the box takes the focus, then the address lets it go, so Back or a reload
  // does not take it again. Only a focus, so an address from anywhere may carry it.
  const replying = allowed && params.get('reply') === '1';
  const replied = () =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.delete('reply');
        return next;
      },
      // The history entry's own state too: closing the task still goes back over it (selection.ts).
      { replace: true, state: location.state as unknown },
    );
  const here = pointed !== null && comments.some((comment) => comment.id === pointed);
  useEffect(() => {
    if (!here) return;
    const row = document.querySelector<HTMLElement>(`[data-comment-id="${CSS.escape(pointed)}"]`);
    if (!row) return;
    row.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
    row.setAttribute('data-pointed', '');
    const timer = setTimeout(() => row.removeAttribute('data-pointed'), 2500);
    return () => clearTimeout(timer);
  }, [here, pointed]);
  if (!allowed && comments.length === 0) return null;
  const people = mentionCandidates(workspace, me, task);

  return (
    <Box component="section" aria-label={t('comments.title')}>
      <Typography variant="subtitle2" color="text.secondary" sx={{ mb: 0.5 }}>
        {comments.length > 0
          ? t('comments.titleCount', { count: comments.length })
          : t('comments.title')}
      </Typography>
      {comments.length > 0 && (
        <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, mb: 1 }}>
          {comments.map((comment) => (
            <CommentRow key={comment.id} comment={comment} people={people} />
          ))}
        </Box>
      )}
      {allowed && (
        <Composer
          people={people}
          label={t('comments.add')}
          submitLabel={t('comments.post')}
          onSubmit={(body) => apply((ctx, ws) => addComment(ctx, ws, task.id, body).workspace)}
          takeFocus={replying}
          onFocused={replied}
        />
      )}
    </Box>
  );
}
