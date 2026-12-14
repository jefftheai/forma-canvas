import { randomUUID as uid } from "node:crypto";
import {
  openQuestions,
  recordAnswer,
  required,
  snapshot,
} from "./decisions.mjs";

const questionLimit = 32;
const optionLimit = 6;

function blocking(value) {
  if (typeof value !== "boolean")
    throw Error("Choose whether this question blocks handover.");
  return value;
}

function option(p, input) {
  const label = required(input?.label, "Option", 160);
  const { detail = "", artefactId } = input;
  if (typeof detail !== "string" || detail.trim().length > 400)
    throw Error("Option details must be at most 400 characters.");
  const result = { id: uid(), label, detail: detail.trim() };
  if (artefactId !== undefined) {
    if (
      typeof artefactId !== "string" ||
      !p.items.some(
        (i) => i.id === artefactId && ["pane", "doc"].includes(i.kind),
      )
    )
      throw Error("Choose a pane or document on this canvas.");
    result.artefactId = artefactId;
  }
  return result;
}

function createQuestion(p, b, author) {
  if (openQuestions(p).length >= questionLimit)
    throw Error(`Settle questions until fewer than ${questionLimit} are open.`);
  if (
    !Array.isArray(b.options) ||
    b.options.length < 2 ||
    b.options.length > optionLimit
  )
    throw Error(`Give the question between 2 and ${optionLimit} options.`);
  const question = {
    id: uid(),
    revision: 1,
    title: required(b.title, "Question", 240),
    author,
    createdAt: Date.now(),
    blocking: blocking(b.blocking),
    options: b.options.map((o) => option(p, o)),
    challenges: [],
  };
  if (b.comparison !== undefined) {
    if (b.comparison !== "duration") throw Error("Unknown comparison.");
    question.comparison = b.comparison;
  }
  const source = snapshot(p, b);
  if (source) question.source = source;
  p.questions ??= [];
  p.questions.push(question);
}

export function mutateQuestion(p, b) {
  const author = required(b.author, "Author", 80);
  if (b.action === "createQuestion") return createQuestion(p, b, author);
  const question = openQuestions(p).find((q) => q.id === b.key);
  if (!question) throw Error("No open question found.");
  if (b.revision !== question.revision)
    throw Error("This question changed. Review it before trying again.");

  const { proposal } = question;
  switch (b.action) {
    case "addOption":
      if (question.options.length >= optionLimit)
        throw Error(`A question can have at most ${optionLimit} options.`);
      question.options.push(option(p, b.option));
      break;
    case "setBlocking":
      question.blocking = blocking(b.blocking);
      break;
    case "proposeAnswer":
      if (proposal)
        throw Error("Agree with or challenge the current proposal first.");
      if (!question.options.some((o) => o.id === b.optionId))
        throw Error("Choose an option on this question.");
      question.proposal = {
        optionId: b.optionId,
        reason: required(b.reason, "Reason", 600),
        author,
        createdAt: Date.now(),
      };
      break;
    case "challengeAnswer":
      if (!proposal) throw Error("There is no proposal to challenge.");
      question.challenges.push({
        optionId: proposal.optionId,
        reason: required(b.reason, "Reason", 600),
        author,
        createdAt: Date.now(),
        proposal,
      });
      delete question.proposal;
      break;
    case "agreeAnswer":
      if (!proposal) throw Error("There is no proposal to agree with.");
      recordAnswer(p, question, author);
      delete question.proposal;
      break;
    default:
      throw Error("Unknown question action.");
  }
  question.revision++;
}
