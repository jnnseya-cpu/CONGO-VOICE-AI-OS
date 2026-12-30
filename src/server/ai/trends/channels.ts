/**
 * Canaux d'activation — Trend Intelligence §7 and Appendix A's runtime rules.
 *
 * Appendix A reserves six routing values and is explicit that the enum "makes
 * no feature available on its own … Other route values remain unavailable until
 * an adapter and policy explicitly enable them."
 *
 * That mechanism is what lets this engine embed here without being cut down.
 * All six values exist, so a brief from any conforming installation validates
 * and the contract stays stable. Two of them are then marked permanently
 * unavailable **on this deployment**, with the reason recorded next to them —
 * because this platform is free for every citizen for ever, has no payment
 * system, and must never market to a person about their own health.
 *
 * The difference matters. A channel that is absent from the enum is a contract
 * fork. A channel that is present and refused is a policy this platform states
 * and a reviewer can read.
 */
import "server-only";

/** Appendix A: `allowed_channels` items. The order is the schema's order. */
export const BRIEF_CHANNELS = [
  "seo",
  "organic_social",
  "sales_enablement",
  "owned_placement",
  "lifecycle",
  "paid",
] as const;

export type BriefChannel = (typeof BRIEF_CHANNELS)[number];

export type ChannelAvailability =
  /** An adapter exists and policy permits it. */
  | "available"
  /** Reserved in the contract; no adapter on this deployment yet. */
  | "not_implemented"
  /** Refused by this deployment's charter. Never becomes available by configuration. */
  | "refused_by_policy";

export interface ChannelRegistration {
  channel: BriefChannel;
  availability: ChannelAvailability;
  /** French, because it is shown to the people running the service. */
  labelFr: string;
  /** Why, in one sentence. Rendered beside the channel in the console. */
  reasonFr: string;
}

/**
 * What this deployment can and will carry.
 *
 * Every channel that publishes is refused, and that is a deletion rather than a
 * setting. The specification's own release gate leans on `owned_placement` —
 * the platform owns its public pages, so an approved change could in principle
 * be applied, measured and rolled back without any third party. The programme
 * declined the capability all the same.
 *
 * The reason is the asymmetry. A silent change to a published page is the one
 * way an invisible subsystem becomes visible to every citizen at once, `/urgence`
 * included, and the page a mother reaches at three in the morning is not a
 * surface to optimise. Held behind a switch, that capability is a configuration
 * a later operator can reverse without understanding why it was off; removed, it
 * is a fact. The machinery that applied, reconciled and rolled back a patch has
 * been deleted outright — see docs/ai-os/18-trend-intelligence.md.
 */
export const CHANNEL_REGISTRY: readonly ChannelRegistration[] = [
  {
    channel: "seo",
    availability: "refused_by_policy",
    labelFr: "Référencement des pages publiques",
    reasonFr:
      "Refusé : aucune page publiée n'est modifiée automatiquement. Une page que la plateforme possède reste écrite et relue par une personne ; le mécanisme d'application de correctifs a été supprimé du code.",
  },
  {
    channel: "owned_placement",
    availability: "refused_by_policy",
    labelFr: "Emplacements sur les surfaces propres",
    reasonFr:
      "Refusé : aucun bandeau ni appel à l'action n'est posé automatiquement sur une surface vue par un citoyen, y compris derrière un indicateur réversible.",
  },
  {
    channel: "organic_social",
    availability: "not_implemented",
    labelFr: "Publication sociale organique",
    reasonFr:
      "Brouillon exportable uniquement : aucun adaptateur de publication n'est installé, et une publication publique ne peut pas toujours être retirée.",
  },
  {
    channel: "sales_enablement",
    availability: "not_implemented",
    labelFr: "Appui aux équipes de terrain",
    reasonFr:
      "Réservé pour les notes d'information destinées aux agents ; aucun adaptateur n'est encore installé.",
  },
  {
    channel: "lifecycle",
    availability: "refused_by_policy",
    labelFr: "Messages de cycle de vie et CRM",
    reasonFr:
      "Refusé : la plateforme n'adresse jamais un message de prospection à un citoyen au sujet de sa santé. Les rappels de soins existent déjà, sont consentis et relèvent du module de notifications.",
  },
  {
    channel: "paid",
    availability: "refused_by_policy",
    labelFr: "Référencement et social payants",
    reasonFr:
      "Refusé : le service est gratuit pour chaque citoyen et la plateforme ne comporte aucun système de paiement ni d'achat média.",
  },
] as const;

const BY_CHANNEL = new Map<BriefChannel, ChannelRegistration>(
  CHANNEL_REGISTRY.map((r) => [r.channel, r]),
);

export function channelRegistration(channel: BriefChannel): ChannelRegistration {
  const found = BY_CHANNEL.get(channel);
  if (found === undefined) {
    throw new Error(`Canal inconnu : ${channel}`);
  }
  return found;
}

export function isChannelAvailable(channel: BriefChannel): boolean {
  return channelRegistration(channel).availability === "available";
}

/** Channels a brief may actually name on this deployment. */
export function availableChannels(): BriefChannel[] {
  return CHANNEL_REGISTRY.filter((r) => r.availability === "available").map((r) => r.channel);
}

export class ChannelRefused extends Error {
  readonly channel: BriefChannel;
  readonly availability: ChannelAvailability;

  constructor(registration: ChannelRegistration) {
    super(`Canal « ${registration.labelFr} » indisponible : ${registration.reasonFr}`);
    this.name = "ChannelRefused";
    this.channel = registration.channel;
    this.availability = registration.availability;
  }
}

/**
 * §2: "If a specific external source or destination has neither permitted
 * key-free access nor a host integration that is already authorised, show that
 * capability as unavailable. Continue the full workflow on available signals
 * and an owned surface. Channel-ready drafts remain exportable."
 *
 * So an unavailable channel does not fail the brief. It is dropped from the
 * live set, the reason is carried, and a draft can still be exported for it —
 * except where policy refuses the channel outright, where no draft is produced
 * at all, because a draft implies an intention to send.
 */
export interface ChannelPlan {
  live: BriefChannel[];
  draftOnly: BriefChannel[];
  refused: Array<{ channel: BriefChannel; reasonFr: string }>;
}

export function planChannels(requested: readonly BriefChannel[]): ChannelPlan {
  const live: BriefChannel[] = [];
  const draftOnly: BriefChannel[] = [];
  const refused: Array<{ channel: BriefChannel; reasonFr: string }> = [];

  for (const channel of requested) {
    const registration = channelRegistration(channel);
    switch (registration.availability) {
      case "available":
        live.push(channel);
        break;
      case "not_implemented":
        draftOnly.push(channel);
        break;
      case "refused_by_policy":
        refused.push({ channel, reasonFr: registration.reasonFr });
        break;
    }
  }
  return { live, draftOnly, refused };
}

/**
 * What an approved action may produce: a draft, and nothing else.
 *
 * `LIVE_ACTION_KINDS` stood here — `seo_metadata_patch` and
 * `owned_content_patch`, the two reversible writes on a surface the platform
 * owns. Both are gone with the channels that carried them. A draft is the whole
 * output of this engine now: a human reads it, and a human publishes it or does
 * not.
 *
 * `seo_page_draft` went too. A refused channel produces no draft at all, because
 * a draft implies an intention to send.
 */
export const DRAFT_ACTION_KINDS = ["organic_social_draft"] as const;

export type ActionKind = (typeof DRAFT_ACTION_KINDS)[number];

