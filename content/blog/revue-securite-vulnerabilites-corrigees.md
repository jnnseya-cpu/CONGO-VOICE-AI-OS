---
slug: revue-securite-vulnerabilites-corrigees
title: "Revue de sécurité : dix failles trouvées et corrigées"
description: "Une revue de sécurité du code entier a trouvé dix faiblesses exploitables. Toutes sont corrigées, chacune prouvée par un test de non-régression."
lang: fr
category: Sécurité et gouvernance
cluster: gouvernance
pillar: false
publishedAt: 2026-12-30
updatedAt: 2026-12-30
author: Direction technique CONGO VOICE AI OS
authorRole: sécurité applicative et revue de code
reviewer: Comité de revue clinique (en cours de constitution)
reviewerRole: relecture des effets cliniques des correctifs
keywords: [revue de sécurité, vulnérabilité corrigée, disponibilité du service, double authentification, divulgation responsable]
entities: [déni de service, boucle d'événements, facteur de travail, authentification à deux facteurs, portée par module, audit de dépendances]
tags: [Sécurité, Gouvernance, Qualité, Preuve, RDC]
imageAlt: "Tableau de suivi des dix vulnérabilités de la revue de sécurité, chacune associée à son correctif et à son test de non-régression"
takeaways:
  - "Une revue de sécurité du code entier a trouvé dix faiblesses exploitables dans un code qui passait déjà tous les contrôles automatiques."
  - "Les deux plus graves touchaient la disponibilité du service et la double authentification, c'est-à-dire la capacité à répondre et la capacité à protéger un compte."
  - "Chaque correctif est accompagné d'un test dont on a vérifié qu'il échoue quand on annule le correctif : la correction est prouvée, pas affirmée."
  - "La onzième faiblesse a été introduite par la revue elle-même et détectée par un test, ce qui dit l'essentiel sur la valeur des tests par rapport aux intentions."
  - "Rien de tout cela ne permet d'écrire que la plateforme est inviolable, et le programme ne l'écrit pas."
faq:
  - q: "Pourquoi publier la liste de ses propres failles plutôt que la corriger en silence ?"
  - a: "Parce qu'un service public vocal demande aux citoyens de lui confier des informations de santé, et que cette confiance ne peut pas reposer sur une affirmation invérifiable. Un programme qui ne publie jamais de faiblesse raconte soit qu'il n'en a pas, ce qui est faux de tout logiciel, soit qu'il ne les cherche pas. Publier les faiblesses fermées est la pratique courante en sécurité applicative : elle permet de juger la méthode, pas seulement le résultat."
  - q: "Les détails publiés ne donnent-ils pas des armes à un attaquant ?"
  - a: "Les faiblesses décrites ici sont corrigées, et l'article décrit des catégories de défaut, pas des modes opératoires. La distinction compte : expliquer qu'une vérification de mot de passe bloquait le serveur aide un lecteur à comprendre le risque, alors que publier la requête exacte qui déclenche le blocage n'aiderait qu'un attaquant. C'est la règle de la divulgation responsable, et elle vaut aussi quand on se l'applique à soi-même."
  - q: "Quelle était la faille la plus grave, en termes compréhensibles ?"
  - a: "La vérification du code PIN consommait tellement de ressources qu'un petit nombre de tentatives de connexion par seconde suffisait à empêcher le serveur de répondre à toute autre demande — y compris une alerte pour un signe de danger en cours. Sur un service de santé, l'atteinte à la disponibilité du service n'est pas une gêne : c'est l'appel auquel personne ne répond. Le calcul a été déplacé hors du fil principal, et la mesure après correction montre que le service continue de répondre pendant qu'un code est vérifié."
  - q: "La double authentification était-elle vraiment contournable ?"
  - a: "Oui, dans un cas précis : la vérification du second facteur était attachée au compte et non à la session. Un attaquant connaissant uniquement le code PIN d'un administrateur pouvait donc profiter de la vérification faite par l'administrateur légitime quelques minutes plus tôt. La vérification est désormais liée à la session qui a saisi le code, et un code ne sert qu'une fois."
  - q: "Que reste-t-il à faire après cette revue ?"
  - a: "Deux choses, nommées dans la documentation de sécurité du programme. Il n'existe pas de détection d'intrusion en temps réel : tout ce qui a été ajouté est une barrière ou une vérification au moment de la construction, pas une surveillance pendant l'exécution. Et aucun test d'intrusion indépendant n'a encore été commandé. Tant que ces deux points tiennent, la posture de sécurité reste incomplète et le programme le dit."
sources:
  - label: "OWASP — Top 10 des risques applicatifs"
  - url: "https://owasp.org/Top10/"
  - label: "NIST — Secure Software Development Framework (SP 800-218)"
  - url: "https://csrc.nist.gov/"
related: [garde-fous-ia-service-public, journal-audit-chaine-verifiable, roles-et-permissions-supervision]
---

Un service public qui demande à une mère de décrire au téléphone les symptômes de son enfant lui demande une forme de confiance très concrète. Cette confiance ne se décrète pas dans une brochure : elle se mérite par une méthode qu'on peut examiner. En décembre 2026, le programme a conduit une **revue de sécurité** de l'intégralité de son code — cinquante-sept mille lignes — non pas sur les modifications récentes, mais sur le système entier, selon un modèle de menace plutôt qu'une liste de bonnes intentions. Elle a trouvé dix faiblesses exploitables. Toutes sont corrigées. Voici ce qu'elles étaient, pourquoi elles existaient malgré les contrôles automatiques, et ce que cet exercice ne permet toujours pas d'affirmer.

## Dix faiblesses dans un code qui passait déjà tous les contrôles

Le point le plus instructif de cette **revue de sécurité** n'est pas le nombre, c'est le contexte. Le code examiné franchissait déjà, sans erreur, un vérificateur de types, un analyseur statique, deux mille cinquante-six tests automatisés, une analyse de sécurité du code, une recherche de secrets accidentellement publiés, un scanner d'image système et un audit des dépendances. Aucun de ces outils n'avait signalé aucune des dix faiblesses.

Les familles de défaut rencontrées sont d'ailleurs celles que recense le [Top 10 des risques applicatifs de l'OWASP](https://owasp.org/Top10/) : contrôle d'accès défaillant, mauvaise configuration, échec d'identification. Cela n'invalide pas les outils ; cela délimite ce qu'ils savent faire. Un vérificateur de types garantit la cohérence des formes de données, pas la justesse d'une règle d'autorisation. Un analyseur statique connaît des motifs connus, pas la logique propre à un programme de santé communautaire. Les tests prouvent que ce qui a été écrit se comporte comme prévu ; ils ne disent rien de ce que personne n'a pensé à écrire. La **revue de sécurité** est précisément l'exercice qui cherche les angles morts des autres dispositifs, et son rendement — dix défauts réels — mesure la taille de ces angles morts plutôt que la négligence de l'équipe.

### Ce que « exploitable » veut dire ici

Chaque faiblesse retenue a été vérifiée contre le code en exécution ou contre une vraie base de données avant d'être qualifiée de défaut. Plusieurs pistes ont été écartées à ce stade : une suspicion d'injection SQL, une suspicion de falsification de requête côté serveur, une suspicion de fuite dans la sérialisation des comptes. Toutes se sont révélées infondées à l'examen. Cette discipline compte : un rapport de sécurité qui liste des soupçons invérifiés fait perdre un temps considérable et finit par ne plus être lu.

## Les dix, en un tableau

Chaque ligne correspond à une faiblesse reproduite, puis fermée. La colonne « preuve » indique le nombre de cas de test qui échouent si l'on annule le correctif.

| Faiblesse | Famille | Ce qu'elle permettait | Preuve |
|---|---|---|---|
| Vérification du PIN sur le fil principal | Disponibilité | Paralyser le service entier depuis une porte publique | 4 cas |
| Second facteur rattaché au compte | Authentification | Atteindre les actions sensibles avec le seul code PIN | 4 cas |
| Plafond de pagination non appliqué | Exposition de données | Obtenir une table entière en une requête | 10 cas |
| Chemins de stockage partiellement choisis par l'appelant | Contrôle d'accès | Sortir du répertoire prévu | 11 cas |
| Téléversements abandonnés jamais supprimés | Disponibilité | Remplir le disque de façon permanente, sans compte | 4 cas |
| Portée par module absente des médias | Contrôle d'accès | Lire la photographie d'un autre module | 7 cas |
| Création et effacement de compte sans second facteur | Authentification | Installer un accès durable depuis une session volée | 2 cas |
| Identifiant de requête renvoyé sans filtrage | Robustesse | Forcer une erreur serveur | 2 cas |
| Appel de vérification non attendu | Authentification | Désactiver silencieusement un contrôle de PIN | 2 cas |
| Neuf signalements sur les dépendances | Chaîne d'approvisionnement | Dépendre de bibliothèques vulnérables | 2 cas |

Chaque **vulnérabilité corrigée** de ce tableau a suivi le même chemin, décrit plus bas : reproduction, mesure, correction minimale, puis vérification que le test échoue bien quand on retire le correctif.

## Les deux plus graves : répondre, et protéger

Deux des dix touchaient les deux propriétés dont dépend tout le reste.

**La capacité à répondre, c'est-à-dire la disponibilité du service.** La vérification du code PIN utilisait une fonction de dérivation volontairement coûteuse — c'est la bonne pratique, puisqu'un code à quatre chiffres n'est protégé que par le prix d'un calcul. Mais ce calcul s'exécutait sur le fil principal du serveur, qu'il immobilisait à chaque tentative. La connexion étant une porte publique, un petit nombre de tentatives par seconde suffisait à paralyser l'ensemble du service : plus aucune requête servie, plus aucune minuterie déclenchée, y compris pour les escalades de signes de danger déjà en cours. Le calcul a été déplacé hors du fil principal, avec un nombre maximal d'opérations simultanées pour borner la mémoire. La mesure après correction montre que le service continue de répondre normalement pendant que plusieurs codes sont vérifiés en parallèle. Le coût du calcul, lui, n'a pas été abaissé : c'est lui qui protège les comptes si une empreinte venait à fuir.

**La capacité à protéger un compte.** La double authentification repose sur un code à six chiffres demandé avant les actions les plus sensibles. Sa vérification était enregistrée sur le compte plutôt que sur la session. Conséquence : dès que l'administrateur légitime avait saisi son code, toute session se réclamant de ce compte bénéficiait de la vérification pendant quinze minutes. Un attaquant qui aurait obtenu le seul code PIN, par hameçonnage ou par-dessus l'épaule, pouvait se connecter depuis son propre appareil et atteindre les actions protégées sans jamais détenir le second facteur. La vérification est désormais rattachée à la session qui a saisi le code, et le code lui-même n'est utilisable qu'une fois : sans cela, la double authentification n'était un second facteur que pour les sessions qui n'en avaient pas besoin.

## Les huit autres, par catégorie

Les autres faiblesses se répartissent en trois familles que la littérature de sécurité applicative connaît bien.

**Les bornes qui n'en étaient pas.** Une limite de pagination se calculait d'une manière qui, devant une valeur non numérique, produisait une absence de limite plutôt qu'une valeur par défaut. Une requête mal formée pouvait donc obtenir une table entière là où le plafond prévu était de deux cents lignes — sur l'annuaire des comptes, le journal d'audit ou la liste des cas. Six endroits du code partageaient ce calcul ; ils passent tous désormais par une seule fonction qui refuse ce qui n'est pas un entier.

**Les ressources sans plafond.** Les téléversements interrompus annonçaient une expiration de vingt-quatre heures que rien n'appliquait, et le point d'entrée des fragments était dispensé de limitation de débit. N'importe quel visiteur, y compris une session anonyme ouverte sans compte, pouvait donc remplir le disque de façon permanente — le même disque que celui de la base de données. Un balayage programmé applique désormais l'expiration annoncée, le nombre de téléversements ouverts par compte est plafonné, et la limitation de débit s'applique. Le même défaut de forme existait sur l'enregistrement automatique des brouillons ; il est plafonné de la même manière.

**Les portées incomplètes.** La restriction par module — un agent de santé voit la santé, un agronome l'agriculture, un enseignant l'éducation — était appliquée à la liste des cas et à rien d'autre. Un enseignant ne pouvait donc pas ouvrir un cas de santé, mais pouvait récupérer la photographie qui y était attachée, l'enregistrement vocal de la personne décrivant ses symptômes et la transcription de l'échange : c'est-à-dire la partie la plus sensible. La portée s'applique désormais aux quatre surfaces, et la consultation d'un média appartenant à autrui est journalisée, comme l'était déjà la consultation de l'annuaire.

S'ajoutent deux corrections plus techniques — un identifiant de requête renvoyé sans filtrage, et des chemins de stockage partiellement choisis par l'appelant — ainsi que la mise à jour des dépendances : neuf signalements de sécurité pesaient sur l'arbre de production, dont deux de gravité haute, et la barrière de qualité du programme était en échec sur ce point. L'arbre n'en porte plus aucun, sans rétrogradation d'aucune bibliothèque.

## La onzième faiblesse, et pourquoi elle est la plus intéressante

Le déplacement du calcul de PIN hors du fil principal a rendu cette vérification asynchrone. Un appel a été oublié dans la conversion. En JavaScript, la négation d'une promesse est toujours fausse : la vérification du code PIN sur la suppression de compte s'est donc trouvée **silencieusement désactivée**, et le vérificateur de types n'a rien signalé, parce que le code était parfaitement correct du point de vue des types.

Un test l'a détecté en quelques minutes. Aucune autre barrière ne l'aurait fait.

La leçon n'est pas « il faut être attentif », qui ne se vérifie pas. C'est qu'une catégorie entière de défaut échappait par construction au vérificateur de types, et qu'une règle d'analyse capable de la voir existait sans être activée. Elle l'est désormais, elle était propre du premier coup sur l'ensemble du code, et on a vérifié qu'elle signale bien la ligne fautive. C'est la seule réponse sérieuse à une erreur humaine : rendre la catégorie détectable par une machine. C'est aussi ce que recommande le [cadre de développement logiciel sécurisé du NIST](https://csrc.nist.gov/), qui demande d'automatiser la détection d'une classe de défaut plutôt que de compter sur la vigilance au cas par cas.

## Ce que la revue ne permet pas d'écrire

Publier des faiblesses fermées relève de la divulgation responsable, et la même règle s'applique quand on se l'applique à soi-même : on décrit des catégories de défaut, jamais le mode opératoire qui les déclenche. Cela posé, le programme n'écrit pas, et n'écrira pas, que sa plateforme est inviolable. La raison n'est pas une prudence juridique mais une position opérationnelle : un service qui se croit imprenable cesse de surveiller, et la première personne à le détromper ne sera pas son équipe. La documentation de sécurité du programme énonce la même chose depuis sa première version — aucun système n'est imprenable — et cette **revue de sécurité** en est désormais la démonstration plutôt que la précaution.

Deux manques subsistent, nommés tels quels :

- **Aucune détection d'intrusion en temps réel.** Les échecs de connexion et les refus d'autorisation sont enregistrés et dénombrables, mais rien ne les surveille pendant qu'ils se produisent. Tout ce que cette revue a ajouté est une barrière ou une vérification au moment de la construction. Un service qui ne voit pas une attaque en cours dépend de quelqu'un qui lira un tableau après coup.
- **Aucun test d'intrusion indépendant.** Il relève du programme et non de l'équipe technique, et il n'a jamais été conduit. Une revue interne, aussi méthodique soit-elle, reste une équipe qui examine son propre travail.

Ce que l'exercice permet d'écrire, en revanche, est vérifiable : dix faiblesses trouvées, dix corrigées, chacune accompagnée d'un test dont on a constaté qu'il échoue lorsqu'on annule le correctif. Cette dernière précision est celle qui distingue une correction prouvée d'une correction affirmée, et c'est la même exigence que le programme applique à ses [garde-fous d'IA en service public](/blog/garde-fous-ia-service-public), à son [journal d'audit vérifiable](/blog/journal-audit-chaine-verifiable) et à sa [matrice de rôles et de permissions](/blog/roles-et-permissions-supervision).

## Comment une faiblesse est qualifiée, puis fermée

La méthode compte autant que le résultat, parce qu'elle est ce qui se reproduit. Chaque candidat suit le même chemin.

D'abord, la **reproduction**. Une hypothèse n'est pas un défaut : elle est vérifiée contre le code en exécution, ou contre une base PostgreSQL réelle montée pour l'occasion, avant d'être écrite nulle part. C'est à cette étape que la limite de pagination a cessé d'être une inquiétude théorique pour devenir un fait mesuré — la base renvoyait bien la table entière. C'est aussi à cette étape que trois suspicions ont été abandonnées.

Ensuite, la **mesure de l'effet**. « Le serveur ralentit » n'est pas une description exploitable ; « une vérification immobilise le fil principal pendant trois cent soixante-dix-sept millisecondes et consomme cent vingt-huit mégaoctets » en est une, parce qu'elle permet de calculer combien de tentatives par seconde suffisent à paralyser le service, et de vérifier après correction que le chiffre a changé.

Puis la **correction minimale**. Un correctif de sécurité qui en profite pour réorganiser du code voisin devient impossible à relire, donc impossible à approuver avec confiance. Chacun des dix se limite à ce que le défaut exige.

Enfin, la **preuve**. Pour chaque correctif, un test est écrit, puis le correctif est temporairement annulé pour vérifier que le test échoue bien. Un test qui passe avant et après une correction ne prouve rien du tout ; c'est la manière dont une barrière devient décorative sans que personne s'en aperçoive. Les dix ont été vérifiés ainsi, un par un.

### Pourquoi la portée de la revue était le code entier

Une revue limitée aux modifications récentes ne trouve que les défauts récents. Or sept des dix faiblesses étaient anciennes : elles dataient de l'écriture initiale des surfaces concernées et avaient traversé chaque revue de modification depuis, parce qu'aucune de ces revues ne regardait l'endroit où elles se trouvaient. Une **revue de sécurité** qui mérite son nom relit le système, pas le dernier changement.

## Pourquoi cela intéresse un ministère ou un bailleur

Un financeur n'achète pas une absence de faille, qui n'existe nulle part. Il achète une capacité à en trouver, à les fermer et à le dire. Les trois se mesurent : le nombre de défauts trouvés par une revue délibérée, le délai entre la découverte et la correction, et la part des correctifs dont la non-régression est prouvée par un test plutôt que par une déclaration. Le programme publie les trois et accepte d'être jugé dessus.

La même logique gouverne le reste de la [gouvernance du programme](/gouvernance) et les engagements pris dans sa [politique de confidentialité](/confidentialite) : énoncer ce qui est vrai, nommer ce qui manque, et faire en sorte qu'un tiers puisse vérifier les deux. C'est aussi ce qui permet aux équipes de terrain de décrire honnêtement le service aux personnes qu'elles accompagnent, comme l'expliquent nos pages sur [les services](/services) et sur [l'accès sans smartphone](/blog/acces-sans-smartphone-ivr-ussd-sms).
