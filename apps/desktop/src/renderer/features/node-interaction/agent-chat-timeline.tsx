import { useMemo, useState } from "react";
import {
  Accordion,
  AccordionHeader,
  AccordionItem,
  AccordionPanel,
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Field,
  Image,
  Input,
  Link,
  List,
  ListItem,
  MessageBar,
  MessageBarBody,
  MessageBarTitle,
  Radio,
  RadioGroup,
  Spinner,
  Text,
  Tooltip
} from "@fluentui/react-components";
import {
  ArrowSync24Regular,
  CheckmarkCircle20Regular,
  ClipboardTaskListLtr24Regular,
  DocumentAdd20Regular,
  DocumentDismiss20Regular,
  DocumentEdit20Regular,
  DocumentEdit24Regular,
  Eye24Regular,
  Image24Regular,
  Lightbulb24Regular,
  PeopleTeam24Regular,
  PlugConnected24Regular,
  QuestionCircle24Regular,
  Search24Regular,
  ShieldCheckmark24Regular,
  WindowConsole20Regular,
  Wrench24Regular
} from "@fluentui/react-icons";
import {
  formatRuntimeValue
} from "./node-interaction-model";
import type {
  AgentTimelineItem,
  ApprovalDecision
} from "./agent-timeline";
import "./agent-chat-timeline.css";

type ApprovalRequestItem = Extract<AgentTimelineItem, { kind: "approval_request" }>;
type UserInputRequestItem = Extract<AgentTimelineItem, { kind: "user_input_request" }>;
type InterruptRequestItem = ApprovalRequestItem | UserInputRequestItem;

/** Renders the Any Harness agent event view model inside a host-provided chat surface. */
export function AgentChatTimeline({
  items,
  agentName,
  onApprovalDecision,
  onUserInputSubmit
}: {
  items: AgentTimelineItem[];
  agentName: string;
  onApprovalDecision?: (item: ApprovalRequestItem, decision: ApprovalDecision) => void;
  onUserInputSubmit?: (item: UserInputRequestItem, answers: Record<string, string>) => void;
}) {
  const [activeRequest, setActiveRequest] = useState<InterruptRequestItem>();
  const [resolvedRequests, setResolvedRequests] = useState<Record<string, string>>({});

  const resolveApproval = (item: ApprovalRequestItem, decision: ApprovalDecision) => {
    setResolvedRequests((current) => ({ ...current, [item.id]: approvalDecisionLabel(decision) }));
    setActiveRequest(undefined);
    onApprovalDecision?.(item, decision);
  };

  const resolveUserInput = (item: UserInputRequestItem, answers: Record<string, string>) => {
    setResolvedRequests((current) => ({ ...current, [item.id]: "Answered" }));
    setActiveRequest(undefined);
    onUserInputSubmit?.(item, answers);
  };

  return (
    <>
      <List className="agentTimeline" aria-label={`${agentName} conversation`}>
        {items.map((item) => (
          <ListItem className={`agentTimelineListItem ${item.kind}`} key={item.id} value={item.id}>
            <AgentTimelineRow
              item={item}
              requestResult={resolvedRequests[item.id]}
              onOpenRequest={() => {
                if (item.kind === "approval_request" || item.kind === "user_input_request") setActiveRequest(item);
              }}
            />
          </ListItem>
        ))}
      </List>
      <InterruptRequestDialog
        item={activeRequest}
        onDismiss={() => setActiveRequest(undefined)}
        onApprovalDecision={resolveApproval}
        onUserInputSubmit={resolveUserInput}
      />
    </>
  );
}

function AgentTimelineRow({
  item,
  requestResult,
  onOpenRequest
}: {
  item: AgentTimelineItem;
  requestResult?: string;
  onOpenRequest: () => void;
}) {
  if (item.kind === "user_message") {
    return (
      <div className="agentPlainUserMessage">
        <Text className="agentTimelineText">{item.text}</Text>
      </div>
    );
  }

  if (item.kind === "agent_message") {
    return (
      <div className="agentPlainAgentMessage">
        <Text className="agentTimelineText">{item.text}</Text>
      </div>
    );
  }

  if (item.kind === "plan") {
    return (
      <EventAccordion icon={<ClipboardTaskListLtr24Regular />} title="Plan">
        <Text weight="semibold">{item.title}</Text>
        <ol className="agentPlanSteps">
          {item.steps.map((step, index) => (
            <li className={step.status} key={`${item.id}-${index}`}>
              {step.status === "inProgress" ? <Spinner size="extra-tiny" /> : <CheckmarkCircle20Regular />}
              <Text>{step.text}</Text>
            </li>
          ))}
        </ol>
      </EventAccordion>
    );
  }

  if (item.kind === "reasoning") {
    return (
      <EventAccordion icon={<Lightbulb24Regular />} title="Reasoning">
        <Text weight="semibold">{item.title}</Text>
        <ul className="agentReasoningSummary">
          {item.summary.map((summary) => <li key={summary}>{summary}</li>)}
        </ul>
        {item.detail && <Text className="agentTimelineSecondary">{item.detail}</Text>}
      </EventAccordion>
    );
  }

  if (item.kind === "command") {
    return (
      <EventAccordion icon={<WindowConsole20Regular />} title="Command">
        <Text weight="semibold" className="mono">{item.command}</Text>
        <div className="agentTimelineMeta mono">{item.cwd}</div>
        {item.output && <pre className="agentTimelineCode">{item.output}</pre>}
        <div className="agentTimelineMeta">
          {item.exitCode !== undefined && <span>Exit code {item.exitCode}</span>}
          {item.durationMs !== undefined && <span>{formatDuration(item.durationMs)}</span>}
        </div>
      </EventAccordion>
    );
  }

  if (item.kind === "file_change") {
    return (
      <EventAccordion icon={<DocumentEdit24Regular />} title="File changes">
        <Text weight="semibold">{item.title}</Text>
        <List className="agentFileChangeList" aria-label={item.title}>
          {item.changes.map((change) => (
            <ListItem key={change.path} value={change.path}>
              <span
                className={`agentFileChangeIcon ${change.kind}`}
                aria-label={fileChangeLabel(change.kind)}
                title={fileChangeLabel(change.kind)}
              >
                {fileChangeIcon(change.kind)}
              </span>
              <Link href={`#${change.path}`}>{change.path}</Link>
              {change.summary && <Text size={200}>{change.summary}</Text>}
            </ListItem>
          ))}
        </List>
      </EventAccordion>
    );
  }

  if (item.kind === "mcp_call") {
    return (
      <EventAccordion icon={<PlugConnected24Regular />} title="MCP call">
        <Text weight="semibold">{item.serverName} / {item.toolName}</Text>
        <RuntimeDetails input={item.input} output={item.output} error={item.error} />
      </EventAccordion>
    );
  }

  if (item.kind === "tool_call") {
    return (
      <EventAccordion icon={<Wrench24Regular />} title="Tool call">
        <Text weight="semibold">{item.name}</Text>
        <RuntimeDetails input={item.input} output={item.output} error={item.error} />
      </EventAccordion>
    );
  }

  if (item.kind === "collaboration") {
    return (
      <EventAccordion icon={<PeopleTeam24Regular />} title="Collaboration">
        <div className="agentTimelineTitle">{item.title}</div>
        <Text weight="semibold">{item.agentName}</Text>
        <Text className="agentTimelineSecondary">{item.detail}</Text>
      </EventAccordion>
    );
  }

  if (item.kind === "web_search") {
    return (
      <EventAccordion icon={<Search24Regular />} title={item.action}>
        <Link href={`https://www.google.com/search?q=${encodeURIComponent(item.query)}`}>{item.query}</Link>
        {item.resultSummary && <Text className="agentTimelineSecondary">{item.resultSummary}</Text>}
      </EventAccordion>
    );
  }

  if (item.kind === "image") {
    return (
      <EventAccordion icon={<Image24Regular />} title="Image">
        <div className="agentTimelineTitle">{item.title}</div>
        {item.description && <Text className="agentTimelineSecondary">{item.description}</Text>}
        {item.src && <Image className="agentTimelineImage" src={item.src} alt={item.description ?? item.title} />}
        {item.path && <Text className="agentTimelineMeta mono">{item.path}</Text>}
      </EventAccordion>
    );
  }

  if (item.kind === "approval_request") {
    return (
      <EventAccordion icon={<ShieldCheckmark24Regular />} title="Approval" defaultOpen>
        <MessageBar intent="warning" layout="multiline">
          <MessageBarBody>
            <MessageBarTitle>{item.title}</MessageBarTitle>
            {item.description}
          </MessageBarBody>
        </MessageBar>
        <Button appearance="primary" size="small" onClick={onOpenRequest}>
          {requestResult ?? "Review request"}
        </Button>
      </EventAccordion>
    );
  }

  if (item.kind === "user_input_request") {
    return (
      <EventAccordion icon={<QuestionCircle24Regular />} title="Input needed" defaultOpen>
        <div className="agentTimelineTitle">{item.title}</div>
        {item.description && <Text className="agentTimelineSecondary">{item.description}</Text>}
        <Button appearance="primary" size="small" onClick={onOpenRequest}>
          {requestResult ?? "Answer questions"}
        </Button>
      </EventAccordion>
    );
  }

  if (item.kind === "review") {
    return (
      <EventAccordion icon={<Eye24Regular />} title="Review">
        <div className="agentTimelineTitle">{item.title}</div>
        <Text className="agentTimelineSecondary">{item.detail}</Text>
      </EventAccordion>
    );
  }

  if (item.kind === "compaction") {
    return (
      <EventAccordion icon={<ArrowSync24Regular />} title="Context compacted">
        <Text className="agentTimelineSecondary">{item.text}</Text>
      </EventAccordion>
    );
  }

  return (
    <MessageBar intent={item.intent} layout="multiline">
      <MessageBarBody>
        <MessageBarTitle>{item.title}</MessageBarTitle>
        {item.text}
      </MessageBarBody>
    </MessageBar>
  );
}

function EventAccordion({
  icon,
  title,
  defaultOpen = false,
  children
}: {
  icon: React.ReactElement;
  title: string;
  defaultOpen?: boolean;
  children: React.ReactNode;
}) {
  return (
    <Accordion collapsible defaultOpenItems={defaultOpen ? ["details"] : []}>
      <AccordionItem value="details">
        <AccordionHeader icon={icon} size="small">{title}</AccordionHeader>
        <AccordionPanel>
          <div className="agentEventDetails">{children}</div>
        </AccordionPanel>
      </AccordionItem>
    </Accordion>
  );
}

function RuntimeDetails({ input, output, error }: { input?: unknown; output?: unknown; error?: unknown }) {
  return (
    <div className="agentRuntimeDetails">
      {input !== undefined && <RuntimeValue label="Input" value={input} />}
      {output !== undefined && <RuntimeValue label="Output" value={output} />}
      {error !== undefined && <RuntimeValue label="Error" value={error} error />}
    </div>
  );
}

function RuntimeValue({ label, value, error = false }: { label: string; value: unknown; error?: boolean }) {
  return (
    <div className={`agentRuntimeValue ${error ? "error" : ""}`}>
      <Text size={200} weight="semibold">{label}</Text>
      <pre className="agentTimelineCode">{formatRuntimeValue(value)}</pre>
    </div>
  );
}

function InterruptRequestDialog({
  item,
  onDismiss,
  onApprovalDecision,
  onUserInputSubmit
}: {
  item?: InterruptRequestItem;
  onDismiss: () => void;
  onApprovalDecision: (item: ApprovalRequestItem, decision: ApprovalDecision) => void;
  onUserInputSubmit: (item: UserInputRequestItem, answers: Record<string, string>) => void;
}) {
  return (
    <Dialog open={Boolean(item)} modalType="modal" onOpenChange={(_event, data) => {
      if (!data.open) onDismiss();
    }}>
      <DialogSurface className="agentRequestDialog">
        {item?.kind === "approval_request" ? (
          <ApprovalDialogBody item={item} onDismiss={onDismiss} onDecision={onApprovalDecision} />
        ) : item?.kind === "user_input_request" ? (
          <UserInputDialogBody item={item} onDismiss={onDismiss} onSubmit={onUserInputSubmit} />
        ) : null}
      </DialogSurface>
    </Dialog>
  );
}

function ApprovalDialogBody({
  item,
  onDismiss,
  onDecision
}: {
  item: ApprovalRequestItem;
  onDismiss: () => void;
  onDecision: (item: ApprovalRequestItem, decision: ApprovalDecision) => void;
}) {
  return (
    <DialogBody>
      <DialogTitle>Approval required</DialogTitle>
      <DialogContent className="agentRequestDialogContent">
        <Text weight="semibold">{item.title}</Text>
        <Text>{item.description}</Text>
        {item.command && <pre className="agentTimelineCode">{item.command}</pre>}
        {item.cwd && <Text className="agentTimelineMeta mono">{item.cwd}</Text>}
      </DialogContent>
      <DialogActions>
        <Button appearance="secondary" onClick={onDismiss}>Cancel</Button>
        {item.availableDecisions.includes("decline") && (
          <Button appearance="secondary" onClick={() => onDecision(item, "decline")}>Decline</Button>
        )}
        {item.availableDecisions.includes("acceptForSession") && (
          <Tooltip content="Allow matching requests for this Agent session" relationship="description">
            <Button appearance="secondary" onClick={() => onDecision(item, "acceptForSession")}>Allow for session</Button>
          </Tooltip>
        )}
        {item.availableDecisions.includes("accept") && (
          <Button appearance="primary" onClick={() => onDecision(item, "accept")}>Allow once</Button>
        )}
      </DialogActions>
    </DialogBody>
  );
}

function UserInputDialogBody({
  item,
  onDismiss,
  onSubmit
}: {
  item: UserInputRequestItem;
  onDismiss: () => void;
  onSubmit: (item: UserInputRequestItem, answers: Record<string, string>) => void;
}) {
  const initialAnswers = useMemo(
    () => Object.fromEntries(item.questions.map((question) => [question.id, question.options[0]?.value ?? ""])),
    [item]
  );
  const [answers, setAnswers] = useState<Record<string, string>>(initialAnswers);
  const [freeform, setFreeform] = useState<Record<string, string>>({});

  return (
    <DialogBody>
      <DialogTitle>{item.title}</DialogTitle>
      <DialogContent className="agentRequestDialogContent">
        {item.description && <Text>{item.description}</Text>}
        {item.questions.map((question) => (
          <Field key={question.id} label={question.label}>
            <div className="agentQuestionChoices">
              <RadioGroup
                value={answers[question.id]}
                onChange={(_event, data) => setAnswers((current) => ({ ...current, [question.id]: data.value }))}
              >
                {question.options.map((option) => (
                  <Radio key={option.value} value={option.value} label={option.label} />
                ))}
                {question.allowFreeform && <Radio value="__other" label="Other" />}
              </RadioGroup>
              {question.allowFreeform && answers[question.id] === "__other" && (
                <Input
                  aria-label={`${question.label} custom answer`}
                  placeholder="Enter another answer"
                  value={freeform[question.id] ?? ""}
                  onChange={(_event, data) => setFreeform((current) => ({ ...current, [question.id]: data.value }))}
                />
              )}
            </div>
          </Field>
        ))}
      </DialogContent>
      <DialogActions>
        <Button appearance="secondary" onClick={onDismiss}>Cancel</Button>
        <Button
          appearance="primary"
          onClick={() => onSubmit(item, Object.fromEntries(Object.entries(answers).map(([key, value]) => [
            key,
            value === "__other" ? freeform[key] ?? "" : value
          ])))}
        >
          Submit
        </Button>
      </DialogActions>
    </DialogBody>
  );
}

function approvalDecisionLabel(decision: ApprovalDecision) {
  if (decision === "accept") return "Allowed once";
  if (decision === "acceptForSession") return "Allowed for session";
  return "Declined";
}

function fileChangeIcon(kind: "add" | "update" | "delete") {
  if (kind === "add") return <DocumentAdd20Regular />;
  if (kind === "delete") return <DocumentDismiss20Regular />;
  return <DocumentEdit20Regular />;
}

function fileChangeLabel(kind: "add" | "update" | "delete") {
  if (kind === "add") return "Added";
  if (kind === "delete") return "Deleted";
  return "Updated";
}

function formatDuration(durationMs: number) {
  return durationMs < 1000 ? `${durationMs} ms` : `${(durationMs / 1000).toFixed(1)} s`;
}
