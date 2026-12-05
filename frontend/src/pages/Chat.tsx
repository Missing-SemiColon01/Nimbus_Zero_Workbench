import { useState, useRef, useEffect, useCallback } from "react"
import {
  FileText,
  BarChart2,
  Image,
  AlertTriangle,
  LockKeyhole,
} from "lucide-react"
import { NimbusMark } from "../components/ui/NimbusMark"
import { ChatMessage } from "../components/chat/ChatMessage"
import { ChatComposer } from "../components/chat/ChatComposer"
import { generateResponse } from "../services/aiService"
import { isBackendAvailable } from "../hooks/useAgentStream"
import { BACKEND_CONFIG } from "../services/backendConfig"
import { useToast } from "../components/ui/Toast"
import type {
  Session,
  Message,
  Attachment,
  AgentStep,
  GeneratedFile,
} from "../types"

interface ChatProps {
  session: Session | null
  onAddMessage: (sessionId: string, message: Message) => void
  onAddMessages?: (sessionId: string, messages: Message[]) => void
  onUpdateMessage: (
    sessionId: string,
    messageId: string,
    updates: Partial<Message>,
  ) => void
}

const SUGGESTIONS = [
  {
    icon: BarChart2,
    label: "Analyze sensor data",
    description: "Find patterns. Spot anomalies.",
    prompt:
      "Analyze the latest sensor data from the process unit and identify any anomalies or deviations from operating thresholds.",
  },
  {
    icon: FileText,
    label: "Analyze a maintenance report",
    description: "Turn complex reports into clarity.",
    prompt:
      "Review the attached maintenance report and summarize key findings, upcoming service requirements, and any safety-critical items.",
  },
  {
    icon: Image,
    label: "Inspect equipment image",
    description: "Take a closer look at your assets.",
    prompt:
      "Analyze this equipment image and identify visible signs of wear, corrosion, or damage that may require maintenance attention.",
  },
  {
    icon: AlertTriangle,
    label: "Generate an incident report",
    description: "From observations to next steps.",
    prompt:
      "Generate a structured safety incident report based on the provided information, including root cause analysis and corrective actions.",
  },
]

export function Chat({
  session,
  onAddMessage,
  onAddMessages,
  onUpdateMessage,
}: ChatProps) {
  const [streaming, setStreaming] = useState(false)
  const [streamingId, setStreamingId] = useState<string | null>(null)
  const [streamContent, setStreamContent] = useState("")

  const [liveSteps, setLiveSteps] = useState<AgentStep[]>([])

  const abortRef = useRef<AbortController | null>(null)
  const messagesEndRef = useRef<HTMLDivElement>(null)
  const stepCounterRef = useRef(0)
  const stepsRef = useRef<AgentStep[]>([])
  const filesRef = useRef<GeneratedFile[]>([])
  const { showToast } = useToast()

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" })
  }, [session?.messages.length, streamContent])

  const nextStepId = () => `step-${++stepCounterRef.current}`

  const addStep = useCallback((step: AgentStep) => {
    stepsRef.current = [...stepsRef.current, step]
    setLiveSteps([...stepsRef.current])
  }, [])

  const updateLastStep = useCallback((updater: (s: AgentStep) => AgentStep) => {
    if (!stepsRef.current.length) return
    const updated = [...stepsRef.current]
    updated[updated.length - 1] = updater(updated[updated.length - 1])
    stepsRef.current = updated
    setLiveSteps([...stepsRef.current])
  }, [])

  const updateStepByTool = useCallback(
    (tool: string, updater: (s: AgentStep) => AgentStep) => {
      const reversed = [...stepsRef.current].reverse()
      const idx = reversed.findIndex((s) => s.tool === tool)
      if (idx < 0) return
      const realIdx = stepsRef.current.length - 1 - idx
      const updated = [...stepsRef.current]
      updated[realIdx] = updater(updated[realIdx])
      stepsRef.current = updated
      setLiveSteps([...stepsRef.current])
    },
    [],
  )

  const sendMessage = useCallback(
    async (content: string, attachments: Attachment[]) => {
      if (!session) return

      const targetSessionId = session.id

      stepsRef.current = []
      filesRef.current = []
      stepCounterRef.current = 0
      setLiveSteps([])

      const userMsg: Message = {
        id: `msg-${Date.now()}`,
        role: "user",
        content,
        timestamp: new Date(),
        attachments: attachments.length > 0 ? attachments : undefined,
      }

      const aiMsgId = `msg-${Date.now() + 1}`
      const aiMsg: Message = {
        id: aiMsgId,
        role: "assistant",
        content: "",
        timestamp: new Date(),
      }

      if (onAddMessages) {
        onAddMessages(targetSessionId, [userMsg, aiMsg])
      } else {
        onAddMessage(targetSessionId, userMsg)
        onAddMessage(targetSessionId, aiMsg)
      }

      setStreamingId(aiMsgId)
      setStreamContent("")
      setStreaming(true)

      const controller = new AbortController()
      abortRef.current = controller

      let accumulated = ""

      try {
        const allMsgs = [...(session.messages || []), userMsg]

        await generateResponse(
          allMsgs,
          (chunk) => {
            accumulated += chunk
            setStreamContent(accumulated)
          },
          controller.signal,
          {
            onThought(text, phase) {
              updateLastStep((s) =>
                s.status === "active" ? { ...s, status: "done" } : s,
              )
              addStep({
                id: nextStepId(),
                label: text,
                status: "active",
                startedAt: Date.now(),
              })
            },
            onToolCallStart(tool, description) {
              updateLastStep((s) =>
                s.status === "active" ? { ...s, status: "done" } : s,
              )
              addStep({
                id: nextStepId(),
                label: description,
                status: "active",
                tool,
                logs: [],
                startedAt: Date.now(),
              })
            },
            onToolCallLog(tool, line) {
              updateStepByTool(tool, (s) => ({
                ...s,
                logs: [...(s.logs ?? []), line],
              }))
            },
            onToolCallEnd(tool, success, duration_ms) {
              updateStepByTool(tool, (s) => ({
                ...s,
                status: "done",
                duration:
                  duration_ms != null
                    ? `${(duration_ms / 1000).toFixed(1)}s`
                    : undefined,
              }))
            },
            onArtifactReady(
              name,
              fileType,
              sizeBytes,
              downloadUrl,
              previewUrl,
            ) {
              const file: GeneratedFile = {
                id: `gf-${Date.now()}`,
                name,
                type: fileType,
                size: `${Math.round(sizeBytes / 1024)} KB`,
                download_url: downloadUrl,
                preview_url: previewUrl,
              }
              filesRef.current = [...filesRef.current, file]
            },
            onTaskComplete(durationMs, model) {
              stepsRef.current = stepsRef.current.map((s) =>
                s.status === "active" ? { ...s, status: "done" } : s,
              )
              stepsRef.current.push({
                id: nextStepId(),
                label: `Completed in ${(durationMs / 1000).toFixed(1)}s${
                  model ? ` · ${model}` : ""
                }`,
                status: "done",
              })
              setLiveSteps([...stepsRef.current])
            },
            onTaskError(error) {
              addStep({
                id: nextStepId(),
                label: `Error: ${error}`,
                status: "done",
              })
              if (!accumulated) {
                accumulated = `Agent encountered an issue: ${error}`
                setStreamContent(accumulated)
              }
            },
          },
          {
            sessionId: targetSessionId,
            images: attachments
              .filter((a) => a.type === "image" && (a.dataUrl || a.url))
              .map((a) => {
                const url = a.dataUrl || a.url!
                if (
                  url.startsWith("data:") &&
                  a.name &&
                  !url.includes("name=")
                ) {
                  return url.replace(
                    "data:",
                    `data:name=${encodeURIComponent(a.name)};`,
                  )
                }
                return url
              }),
            documents: attachments
              .filter((a) => a.type !== "image" && (a.dataUrl || a.url))
              .map((a) => {
                const url = a.dataUrl || a.url!
                if (
                  url.startsWith("data:") &&
                  a.name &&
                  !url.includes("name=")
                ) {
                  return url.replace(
                    "data:",
                    `data:name=${encodeURIComponent(a.name)};`,
                  )
                }
                return url
              }),
          },
        )

        const finalSteps = stepsRef.current.map((s) =>
          s.status === "active" ? { ...s, status: "done" as const } : s,
        )

        onUpdateMessage(targetSessionId, aiMsgId, {
          content: accumulated || "No response received from agent.",
          agentSteps: finalSteps.length > 0 ? finalSteps : undefined,
          generatedFiles:
            filesRef.current.length > 0 ? filesRef.current : undefined,
        })
      } catch (err: any) {
        const finalSteps = stepsRef.current.map((s) =>
          s.status === "active" ? { ...s, status: "done" as const } : s,
        )
        if (!controller.signal.aborted) {
          const errorMsg =
            err?.message ||
            "Unable to connect to Nimbus Zero backend at http://localhost:8000. Please ensure the backend is running."
          onUpdateMessage(targetSessionId, aiMsgId, {
            content: accumulated || errorMsg,
            agentSteps: finalSteps.length > 0 ? finalSteps : undefined,
          })
        } else {
          onUpdateMessage(targetSessionId, aiMsgId, { content: accumulated })
        }
      } finally {
        setStreaming(false)
        setStreamingId(null)
        setStreamContent("")
        setLiveSteps([])
        abortRef.current = null
      }
    },
    [
      session,
      onAddMessage,
      onAddMessages,
      onUpdateMessage,
      addStep,
      updateLastStep,
      updateStepByTool,
    ],
  )

  function handleStop() {
    abortRef.current?.abort()
    showToast("Generation stopped", "info")
  }

  function handleSuggestion(prompt: string) {
    sendMessage(prompt, [])
  }

  if (!session) {
    return (
      <div className="flex-1 flex items-center justify-center p-8 text-center">
        <div>
          <div className="empty-mark">
            <NimbusMark size={44} />
          </div>
          <div className="text-lg font-semibold text-[var(--text-primary)] mb-1">
            No active session
          </div>
          <div className="text-sm text-[var(--text-muted)]">
            Select a session or create a new one to begin.
          </div>
        </div>
      </div>
    )
  }

  const messages = session.messages || []
  const isEmpty = messages.length === 0

  return (
    <div
      className={`chat-workspace flex-1 flex flex-col min-h-0 overflow-hidden ${
        isEmpty ? "is-empty" : "has-messages"
      }`}
    >
      <div className="chat-scroll flex-1 overflow-y-auto">
        <div className="conversation-column">
          <div className="session-status">
            <LockKeyhole size={12} />
            <span>Secure session · Processing on-premise</span>
            {isBackendAvailable && <span className="live-label">LIVE</span>}
          </div>

          {isEmpty && (
            <div className="chat-welcome">
              <div className="welcome-eyebrow">
                <NimbusMark size={27} />
                <span>YOUR PRIVATE WORKSPACE</span>
              </div>
              <h1>
                Intelligence,
                <br />
                <span>on your terms.</span>
              </h1>
              <p className="welcome-description">
                A little clarity for your most complex work. Analyze, inspect,
                <br className="hidden sm:block" /> and create — securely within
                your infrastructure.
              </p>
              <div className="suggestions-heading">A place to start</div>
              <div className="suggestion-grid">
                {SUGGESTIONS.map((s) => (
                  <button
                    key={s.label}
                    onClick={() => handleSuggestion(s.prompt)}
                    className="suggestion-card"
                  >
                    <span className="suggestion-icon">
                      <s.icon size={19} strokeWidth={1.6} />
                    </span>
                    <span>
                      <strong>{s.label}</strong>
                      <small>{s.description}</small>
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {messages.map((msg) => (
            <ChatMessage
              key={msg.id}
              message={msg}
              streaming={streaming && msg.id === streamingId}
              streamContent={
                streaming && msg.id === streamingId ? streamContent : undefined
              }
              liveSteps={
                streaming && msg.id === streamingId ? liveSteps : undefined
              }
              onLike={() =>
                onUpdateMessage(session.id, msg.id, {
                  liked: !msg.liked,
                  disliked: false,
                })
              }
              onDislike={() =>
                onUpdateMessage(session.id, msg.id, {
                  disliked: !msg.disliked,
                  liked: false,
                })
              }
              onRegenerate={() => {
                if (streaming) return
                showToast("Regenerating response...")
                onUpdateMessage(session.id, msg.id, {
                  content: "Regenerating...",
                })
                setTimeout(() => {
                  const prev = messages[messages.indexOf(msg) - 1]
                  if (prev) sendMessage(prev.content, prev.attachments || [])
                }, 500)
              }}
            />
          ))}
          <div ref={messagesEndRef} className="conversation-end" />
        </div>
      </div>

      <ChatComposer
        onSend={sendMessage}
        streaming={streaming}
        onStop={handleStop}
      />
    </div>
  )
}
