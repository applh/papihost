'use client';

import React, { useState } from 'react';
import { ArrowRight, CheckCircle2, AlertCircle } from 'lucide-react';
import { CONTACT_TOPICS, type ContactTopicId } from '@/lib/contactTopics';

interface ContactFormProps {
  recipientEmail: string;
  selectedTopic: ContactTopicId;
  onTopicChange: (topic: ContactTopicId) => void;
}

interface FieldErrors {
  name?: string;
  email?: string;
  organization?: string;
  message?: string;
}

interface SubmissionSuccess {
  referenceId: string;
  to: string;
  message: string;
  topicLabel: string;
  submittedTopic: ContactTopicId;
}

export default function ContactForm({
  recipientEmail,
  selectedTopic,
  onTopicChange,
}: ContactFormProps) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [organization, setOrganization] = useState('');
  const [message, setMessage] = useState('');
  const [website, setWebsite] = useState('');

  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [success, setSuccess] = useState<SubmissionSuccess | null>(null);

  const activeSuccess =
    success && success.submittedTopic === selectedTopic ? success : null;

  function validateClient(): FieldErrors {
    const errors: FieldErrors = {};
    if (name.trim().length < 2) {
      errors.name = 'Please enter your name (at least 2 characters).';
    }
    const trimmedEmail = email.trim();
    if (!trimmedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      errors.email = 'Please enter a valid email address.';
    }
    if (message.trim().length < 10) {
      errors.message = 'Please include a brief message (at least 10 characters).';
    }
    return errors;
  }

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setFormError(null);

    const clientErrors = validateClient();
    if (Object.keys(clientErrors).length > 0) {
      setFieldErrors(clientErrors);
      setFormError('Please correct the highlighted fields before sending.');
      return;
    }

    setFieldErrors({});
    setSubmitting(true);

    try {
      const res = await fetch('/api/contact', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          name: name.trim(),
          email: email.trim(),
          organization: organization.trim(),
          topic: selectedTopic,
          message: message.trim(),
          website,
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        if (data.fieldErrors && typeof data.fieldErrors === 'object') {
          setFieldErrors(data.fieldErrors as FieldErrors);
        }
        setFormError(
          typeof data.error === 'string'
            ? data.error
            : `Unable to submit your message right now. You can also write directly to ${recipientEmail}.`
        );
        return;
      }

      setSuccess({
        referenceId: String(data.referenceId || 'APPLH-RECEIVED'),
        to: String(data.to || recipientEmail),
        message: String(data.message || `Your inquiry has been queued for ${recipientEmail}.`),
        topicLabel: String(
          data.topicLabel ||
            CONTACT_TOPICS.find((t) => t.id === selectedTopic)?.label ||
            'General Studio Inquiry'
        ),
        submittedTopic: selectedTopic,
      });
      setName('');
      setEmail('');
      setOrganization('');
      setMessage('');
      setWebsite('');
    } catch {
      setFormError(
        `Network error while sending your message. Please try again or email ${recipientEmail} directly.`
      );
    } finally {
      setSubmitting(false);
    }
  }

  if (activeSuccess) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="bg-white border border-slate-200 rounded-xl p-7 sm:p-8 space-y-5"
      >
        <div className="flex items-start gap-3">
          <CheckCircle2 className="w-5 h-5 text-green-700 shrink-0 mt-0.5" aria-hidden="true" />
          <div>
            <h3 className="font-display text-lg font-semibold text-slate-900">
              Inquiry received by applh.com
            </h3>
            <p className="mt-1.5 text-sm text-slate-600 leading-relaxed">{activeSuccess.message}</p>
          </div>
        </div>

        <dl className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-4 border-t border-slate-200 text-xs">
          <div>
            <dt className="text-slate-500">Reference</dt>
            <dd className="mt-1 font-mono tabular-nums font-medium text-slate-900">
              {activeSuccess.referenceId}
            </dd>
          </div>
          <div>
            <dt className="text-slate-500">Routed Destination</dt>
            <dd className="mt-1 font-mono font-medium text-slate-900">{activeSuccess.to}</dd>
          </div>
          <div className="sm:col-span-2">
            <dt className="text-slate-500">Ecosystem Focus</dt>
            <dd className="mt-1 font-medium text-slate-900">{activeSuccess.topicLabel}</dd>
          </div>
        </dl>

        <div className="pt-2">
          <button
            type="button"
            onClick={() => setSuccess(null)}
            className="h-10 px-4 bg-white hover:bg-slate-50 border border-slate-300 text-slate-800 text-sm font-medium rounded-lg transition-colors whitespace-nowrap"
          >
            Send Another Message
          </button>
        </div>
      </div>
    );
  }

  return (
    <form
      onSubmit={handleSubmit}
      noValidate
      aria-label="Contact applh.com studio"
      className="bg-white border border-slate-200 rounded-xl p-6 sm:p-8 space-y-5"
    >
      {formError && (
        <div
          role="alert"
          className="flex items-start gap-2.5 text-sm text-red-800 bg-red-50 border border-red-200 rounded-lg px-4 py-3"
        >
          <AlertCircle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{formError}</span>
        </div>
      )}

      {/* Accessible honeypot field */}
      <div className="sr-only" aria-hidden="true">
        <label htmlFor="contact-website">Leave this field blank</label>
        <input
          id="contact-website"
          name="website"
          type="text"
          tabIndex={-1}
          autoComplete="off"
          value={website}
          onChange={(e) => setWebsite(e.target.value)}
        />
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <label htmlFor="contact-name" className="block text-xs font-semibold text-slate-800 mb-1.5">
            Full Name
          </label>
          <input
            id="contact-name"
            name="name"
            type="text"
            required
            autoComplete="name"
            maxLength={120}
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              if (fieldErrors.name) setFieldErrors((prev) => ({ ...prev, name: undefined }));
            }}
            aria-invalid={Boolean(fieldErrors.name)}
            aria-describedby={fieldErrors.name ? 'contact-name-error' : undefined}
            placeholder="Camille Laurent"
            className={`w-full h-11 px-3.5 text-sm bg-white border rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700 transition-colors ${
              fieldErrors.name ? 'border-red-500' : 'border-slate-300'
            }`}
          />
          {fieldErrors.name && (
            <p id="contact-name-error" className="mt-1.5 text-xs text-red-700">
              {fieldErrors.name}
            </p>
          )}
        </div>

        <div>
          <label htmlFor="contact-email" className="block text-xs font-semibold text-slate-800 mb-1.5">
            Email Address
          </label>
          <input
            id="contact-email"
            name="email"
            type="email"
            required
            autoComplete="email"
            maxLength={254}
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
              if (fieldErrors.email) setFieldErrors((prev) => ({ ...prev, email: undefined }));
            }}
            aria-invalid={Boolean(fieldErrors.email)}
            aria-describedby={fieldErrors.email ? 'contact-email-error' : undefined}
            placeholder="camille@company.com"
            className={`w-full h-11 px-3.5 text-sm bg-white border rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700 transition-colors ${
              fieldErrors.email ? 'border-red-500' : 'border-slate-300'
            }`}
          />
          {fieldErrors.email && (
            <p id="contact-email-error" className="mt-1.5 text-xs text-red-700">
              {fieldErrors.email}
            </p>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <label
            htmlFor="contact-organization"
            className="block text-xs font-semibold text-slate-800 mb-1.5"
          >
            Organization (Optional)
          </label>
          <input
            id="contact-organization"
            name="organization"
            type="text"
            autoComplete="organization"
            maxLength={120}
            value={organization}
            onChange={(e) => setOrganization(e.target.value)}
            placeholder="Studio, company, or team"
            className="w-full h-11 px-3.5 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700 transition-colors"
          />
        </div>

        <div>
          <label htmlFor="contact-topic" className="block text-xs font-semibold text-slate-800 mb-1.5">
            Ecosystem Focus
          </label>
          <select
            id="contact-topic"
            name="topic"
            value={selectedTopic}
            onChange={(e) => onTopicChange(e.target.value as ContactTopicId)}
            className="w-full h-11 px-3.5 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700 transition-colors"
          >
            {CONTACT_TOPICS.map((topic) => (
              <option key={topic.id} value={topic.id}>
                {topic.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div>
        <label htmlFor="contact-message" className="block text-xs font-semibold text-slate-800 mb-1.5">
          Message
        </label>
        <textarea
          id="contact-message"
          name="message"
          required
          rows={5}
          maxLength={3000}
          value={message}
          onChange={(e) => {
            setMessage(e.target.value);
            if (fieldErrors.message) setFieldErrors((prev) => ({ ...prev, message: undefined }));
          }}
          aria-invalid={Boolean(fieldErrors.message)}
          aria-describedby={fieldErrors.message ? 'contact-message-error' : 'contact-message-hint'}
          placeholder="Tell us about your project, product collaboration, or AI training goals..."
          className={`w-full px-3.5 py-3 text-sm bg-white border rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700 transition-colors resize-y ${
            fieldErrors.message ? 'border-red-500' : 'border-slate-300'
          }`}
        />
        {fieldErrors.message ? (
          <p id="contact-message-error" className="mt-1.5 text-xs text-red-700">
            {fieldErrors.message}
          </p>
        ) : (
          <p id="contact-message-hint" className="mt-1.5 text-xs text-slate-500">
            Delivered to <span className="font-mono text-slate-700">{recipientEmail}</span> via studio mail routing.
          </p>
        )}
      </div>

      <button
        type="submit"
        disabled={submitting}
        className="w-full h-11 px-5 bg-blue-700 hover:bg-blue-800 disabled:bg-blue-400 text-white text-sm font-semibold rounded-lg transition-colors inline-flex items-center justify-center gap-2 whitespace-nowrap"
      >
        <span>{submitting ? 'Sending Message...' : 'Send Message'}</span>
        <ArrowRight className="w-4 h-4 shrink-0" aria-hidden="true" />
      </button>
    </form>
  );
}
