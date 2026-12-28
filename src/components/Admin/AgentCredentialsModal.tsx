import React, { useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Mail,
  MessageSquare,
  X,
} from 'lucide-react';
import {
  buildAgentWelcomeMessage,
  GeneratedAgentCredentials,
} from '../../lib/agentAccountProvisioning';

interface AgentCredentialsModalProps {
  credentials: GeneratedAgentCredentials | null;
  onClose: () => void;
}

export default function AgentCredentialsModal({
  credentials,
  onClose,
}: AgentCredentialsModalProps) {
  const [copiedField, setCopiedField] = useState<'email' | 'password' | 'url' | 'message' | null>(null);
  const [showPassword, setShowPassword] = useState(true);

  if (!credentials) return null;

  const copyText = async (
    value: string,
    field: 'email' | 'password' | 'url' | 'message'
  ) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(field);
      window.setTimeout(() => {
        setCopiedField((prev) => (prev === field ? null : prev));
      }, 2200);
    } catch {
      // Clipboard API may be blocked in some contexts
    }
  };

  const welcomeMessage = buildAgentWelcomeMessage(credentials);
  const isCreated = credentials.status === 'created';
  const isLinked = credentials.status === 'linked';

  return (
    <div className="fixed inset-0 z-[70] bg-slate-950/50 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-md shadow-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div
              className={
                credentials.status === 'error'
                  ? 'h-10 w-10 rounded-xl bg-amber-50 border border-amber-200 text-amber-700 flex items-center justify-center shrink-0'
                  : 'h-10 w-10 rounded-xl bg-[#F0FDFA] border border-[#99F6E4] text-[#0F766E] flex items-center justify-center shrink-0'
              }
            >
              {credentials.status === 'error' ? (
                <AlertCircle className="h-5 w-5" />
              ) : (
                <KeyRound className="h-5 w-5" />
              )}
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-950">
                {isCreated
                  ? 'Agent Login Created'
                  : isLinked
                  ? 'Agent Linked to Existing User'
                  : 'Agent Saved (Login Pending)'}
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                {credentials.agentName} ·{' '}
                <span className="font-mono font-semibold text-slate-700">
                  {credentials.agentCode}
                </span>
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close credentials dialog"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-6 space-y-4">
          {credentials.message && (
            <div
              className={
                credentials.status === 'error'
                  ? 'rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-2.5 text-xs text-amber-800'
                  : 'rounded-xl bg-emerald-50 border border-emerald-200 px-3.5 py-2.5 text-xs text-emerald-800 flex items-start gap-2'
              }
            >
              {isLinked && <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5 text-emerald-600" />}
              <span>{credentials.message}</span>
            </div>
          )}

          {isCreated && (
            <div className="rounded-xl bg-[#F0FDFA] border border-[#99F6E4] px-3.5 py-2.5 text-[11px] text-[#115E59]">
              <strong>Save or share this password now.</strong> For security, this password is not stored in plain text and will not be shown again.
            </div>
          )}

          <div className="space-y-3">
            {/* Login URL */}
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 flex items-center gap-1">
                  <ExternalLink className="h-3 w-3" />
                  Agent Login URL
                </span>
                <button
                  type="button"
                  onClick={() => copyText(credentials.loginUrl, 'url')}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#0F766E] hover:text-[#115E59] cursor-pointer"
                >
                  {copiedField === 'url' ? (
                    <>
                      <Check className="h-3 w-3" /> Copied
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" /> Copy
                    </>
                  )}
                </button>
              </div>
              <p className="text-xs font-mono text-slate-900 break-all">{credentials.loginUrl}</p>
            </div>

            {/* Email */}
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 flex items-center gap-1">
                  <Mail className="h-3 w-3" />
                  Login Email
                </span>
                <button
                  type="button"
                  onClick={() => copyText(credentials.email, 'email')}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#0F766E] hover:text-[#115E59] cursor-pointer"
                >
                  {copiedField === 'email' ? (
                    <>
                      <Check className="h-3 w-3" /> Copied
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" /> Copy
                    </>
                  )}
                </button>
              </div>
              <p className="text-sm font-mono font-semibold text-slate-950 break-all">
                {credentials.email}
              </p>
            </div>

            {/* Generated Password */}
            {credentials.password && (
              <div className="rounded-xl border border-[#99F6E4] bg-white p-3 space-y-1">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-[#0F766E] flex items-center gap-1">
                    <KeyRound className="h-3 w-3" />
                    Generated Password
                  </span>
                  <div className="flex items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 hover:text-slate-800 cursor-pointer"
                    >
                      {showPassword ? (
                        <>
                          <EyeOff className="h-3 w-3" /> Hide
                        </>
                      ) : (
                        <>
                          <Eye className="h-3 w-3" /> Show
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => copyText(credentials.password || '', 'password')}
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#0F766E] hover:text-[#115E59] cursor-pointer"
                    >
                      {copiedField === 'password' ? (
                        <>
                          <Check className="h-3 w-3" /> Copied
                        </>
                      ) : (
                        <>
                          <Copy className="h-3 w-3" /> Copy
                        </>
                      )}
                    </button>
                  </div>
                </div>
                <p className="text-base font-mono font-bold tracking-wider text-slate-950 select-all">
                  {showPassword ? credentials.password : '••••••••••••'}
                </p>
              </div>
            )}
          </div>
        </div>

        <div className="px-6 py-4 border-t border-slate-100 bg-slate-50/70 flex flex-wrap items-center justify-between gap-2">
          {isCreated ? (
            <button
              type="button"
              onClick={() => copyText(welcomeMessage, 'message')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-[#99F6E4] bg-white hover:bg-[#F0FDFA] text-[#0F766E] text-xs font-semibold transition-colors cursor-pointer"
            >
              {copiedField === 'message' ? (
                <>
                  <Check className="h-3.5 w-3.5" />
                  <span>Message Copied!</span>
                </>
              ) : (
                <>
                  <MessageSquare className="h-3.5 w-3.5" />
                  <span>Copy Welcome Message</span>
                </>
              )}
            </button>
          ) : (
            <div />
          )}

          <button
            type="button"
            onClick={onClose}
            className="px-5 py-2 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold cursor-pointer"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
