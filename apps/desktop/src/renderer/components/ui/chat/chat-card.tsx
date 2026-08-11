import React, { useState } from "react";
import {
  Button,
  MessageBar,
  MessageBarBody,
  Spinner,
  Textarea,
  Tooltip
} from "@fluentui/react-components";
import {
  ArrowUp20Regular,
  Stop16Regular
} from "@fluentui/react-icons";
import "./chat-card.css";

export interface ChatCardProps {
  messages: React.ReactNode;
  className?: string;
  ariaLabel?: string;
  inputAriaLabel?: string;
  value?: string;
  defaultValue?: string;
  active?: boolean;
  stopping?: boolean;
  error?: React.ReactNode;
  placeholder?: string;
  activePlaceholder?: string;
  stoppingPlaceholder?: string;
  hint?: React.ReactNode;
  composerAction?: React.ReactNode;
  disabled?: boolean;
  disabledPlaceholder?: string;
  onValueChange?: (value: string) => void;
  onSend: (message: string) => void | Promise<void>;
  onStop?: () => void | Promise<void>;
}

export function ChatCard({
  messages,
  className,
  ariaLabel = "Chat",
  inputAriaLabel = "Message",
  value,
  defaultValue = "",
  active = false,
  stopping = false,
  error,
  placeholder = "Write a message…",
  activePlaceholder = "Running…",
  stoppingPlaceholder = "Stopping…",
  hint = "Enter to send · Shift+Enter for a new line",
  composerAction,
  disabled = false,
  disabledPlaceholder = "Loading…",
  onValueChange,
  onSend,
  onStop
}: ChatCardProps) {
  const [internalValue, setInternalValue] = useState(defaultValue);
  const draft = value ?? internalValue;
  const updateDraft = (next: string) => {
    if (value === undefined) setInternalValue(next);
    onValueChange?.(next);
  };
  const submit = () => {
    const message = messageToSubmit(draft, active || disabled);
    if (!message) return;
    updateDraft("");
    void onSend(message);
  };
  const actionLabel = stopping ? "Stopping" : active ? "Stop" : "Send";

  return (
    <section className={["chatCard", className].filter(Boolean).join(" ")} aria-label={ariaLabel}>
      <div className="chatCardMessages">{messages}</div>
      {error && (
        <MessageBar className="chatCardError" intent="error" layout="multiline">
          <MessageBarBody>{error}</MessageBarBody>
        </MessageBar>
      )}
      <form
        className={`chatCardComposer ${active || disabled ? "disabled" : ""}`}
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <div className="chatCardComposerTop">
          <Textarea
            className="chatCardInput"
            aria-label={inputAriaLabel}
            aria-keyshortcuts="Enter"
            placeholder={stopping ? stoppingPlaceholder : active ? activePlaceholder : disabled ? disabledPlaceholder : placeholder}
            resize="none"
            disabled={active || disabled}
            value={draft}
            onChange={(_event, data) => updateDraft(data.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                submit();
              }
            }}
          />
          {(!active || onStop) && (
            <Tooltip content={actionLabel} relationship="label">
              <Button
                appearance={active ? "secondary" : "primary"}
                className={`chatCardAction ${active ? "stop" : ""}`}
                aria-label={actionLabel}
                type={active ? "button" : "submit"}
                disabled={disabled || stopping || (active ? !onStop : !draft.trim())}
                onClick={active && onStop ? () => void onStop() : undefined}
                icon={stopping ? <Spinner size="tiny" /> : active ? <Stop16Regular /> : <ArrowUp20Regular />}
              />
            </Tooltip>
          )}
        </div>
        {(composerAction || hint) && (
          <footer className="chatCardFooter">
            <span className="chatCardFooterAction">{composerAction}</span>
            {hint && <span className="chatCardHint">{hint}</span>}
          </footer>
        )}
      </form>
    </section>
  );
}

export function messageToSubmit(value: string, active: boolean) {
  if (active) return undefined;
  const normalized = value.trim();
  return normalized || undefined;
}
