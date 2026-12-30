---
slug: barrieres-qualite-correction-automatique
title: "Correction automatique : réparer sans jamais affaiblir"
description: "La correction automatique du programme ne dispose que de deux réparations : elle relit son propre diff et annule tout ce qu'elle n'a pas le droit de garder."
lang: fr
category: Technologie et architecture
cluster: plateforme
pillar: false
publishedAt: 2026-12-30
updatedAt: 2026-12-30
author: Direction technique CONGO VOICE AI OS
authorRole: ingénierie de la qualité et outillage
reviewer: Comité de revue clinique (en cours de constitution)
reviewerRole: relecture des règles de sécurité clinique protégées
keywords: [correction automatique, barrière de qualité, inventaire verrouillé, dette de sécurité, revue de code]
entities: [intégration continue, analyse statique, test de non-régression, verrou d'inventaire, demande de fusion, dépendances]
tags: [Qualité, Technologie, Sécurité, Automatisation, RDC]
imageAlt: "Chaîne de barrières de qualité : types, style, inventaire, migrations, tests et dépendances, avec la réparation autorisée en aval"
takeaways:
  - "Le moyen le moins cher de faire passer n'importe quelle barrière de qualité est de la supprimer, et cela ressemble à une réparation dans une chaîne verte."
  - "Le correcteur du programme ne dispose que de deux réparations, toutes deux incapables de changer un comportement."
  - "Après chaque réparation, il relit le diff qu'il vient de produire et annule tout ce qu'il n'a pas le droit de garder, au lieu de faire confiance à ses outils."
  - "Les types, les tests, les migrations et le verrou d'inventaire n'ont aucune réparation automatique : un échec y est un défaut, et un défaut demande une personne."
  - "Un correcteur capable de déclarer lui-même une dérive d'inventaire transforme le verrou en formalité."
faq:
  - q: "Pourquoi limiter un correcteur automatique à deux réparations seulement ?"
  - a: "Parce que la liste des réparations possibles est aussi la liste des dégâts possibles. Un correcteur libre de modifier le code finira par faire taire une erreur de type avec une annotation permissive, par désactiver une règle de style avec un commentaire, par faire passer un test en le sautant. Chacune de ces actions produit une chaîne verte au-dessus d'une plateforme devenue moins sûre. Les deux réparations autorisées — la mise en forme et la mise à jour d'une dépendance dans la plage déjà permise — ne peuvent pas changer ce que le programme fait."
  - q: "Comment le correcteur s'empêche-t-il d'aller au-delà ?"
  - a: "Il relit le résultat. Après avoir lancé une réparation, il examine le diff produit, et si celui-ci touche un fichier protégé ou introduit une suppression de contrôle, un test sauté ou un seuil abaissé, il annule l'intégralité de la réparation. La garantie ne repose donc pas sur le bon comportement des outils utilisés, mais sur la lecture de ce qu'ils ont fait — ce qui est la seule chose vérifiable."
  - q: "Que se passe-t-il quand il ne peut rien réparer ?"
  - a: "Il le dit. Les échecs qu'il n'a pas le droit de corriger sont rassemblés dans une seule demande de suivi, avec le diagnostic et l'extrait d'erreur, mise à jour à chaque exécution plutôt que dupliquée. Une erreur de type, un test en échec, une migration risquée ou une dérive d'inventaire sont des défauts réels : la réparation en est de l'ingénierie, pas de l'automatisme."
  - q: "Pourquoi le verrou d'inventaire ne peut-il pas être déclaré automatiquement ?"
  - a: "Parce que déclarer une dérive est une affirmation humaine : quelqu'un dit que l'ajout ou la suppression était voulu. Un correcteur qui déclare sa propre dérive supprime exactement l'information que le verrou existe pour produire. La commande de déclaration existe, elle est volontairement absente de l'outil, et l'outil l'a vérifié sur lui-même : lors de sa première exécution réelle, il a refusé de déclarer la dérive causée par ses propres fichiers."
  - q: "L'outil lui-même ne devient-il pas une cible ?"
  - a: "Si, et c'est traité comme tel. Une automatisation disposant d'un droit d'écriture qui exécuterait du code venu d'une demande de fusion extérieure serait une compromission de la chaîne d'approvisionnement : n'importe qui pouvant ouvrir une demande exécuterait des commandes au nom du dépôt. Les déclencheurs correspondants ne sont pas utilisés, un test vérifie leur absence, et les droits accordés permettent de proposer une modification, jamais de la fusionner."
sources:
  - label: "OWASP — Top 10 des risques applicatifs"
  - url: "https://owasp.org/Top10/"
  - label: "NIST — Secure Software Development Framework (SP 800-218)"
  - url: "https://csrc.nist.gov/"
related: [garde-fous-ia-service-public, revue-securite-vulnerabilites-corrigees, orchestration-interaction-dix-etapes]
---

L'outil le plus dangereux d'un dépôt de code n'est pas celui qui déploie : c'est celui qui répare. La raison tient en une phrase. Le moyen le moins cher de faire passer n'importe quelle **barrière de qualité** est de la supprimer, et une barrière supprimée produit exactement le même résultat visible qu'un défaut corrigé — une chaîne d'intégration continue verte. Le programme s'est doté d'un mécanisme de **correction automatique**, et l'essentiel de sa conception consiste à l'empêcher de réparer de cette façon-là.

## Ce que « réparer en affaiblissant » veut dire

Les exemples ne sont pas théoriques ; ce sont les gestes que toute équipe connaît et que la pression d'une échéance rend tentants.

- Une erreur du vérificateur de types se tait en annotant la valeur comme acceptant n'importe quoi.
- Une règle de style se tait en ajoutant un commentaire de désactivation au-dessus de la ligne.
- Un test en échec passe si on le marque comme ignoré.
- Un seuil de couverture devient atteignable si on l'abaisse.
- Une dérive d'inventaire disparaît si on la déclare comme voulue.

Chacun de ces cinq gestes produit une chaîne verte. Aucun ne corrige quoi que ce soit. Sur cette plateforme, la règle que l'on ferait taire peut être celle qui déclenche l'escalade d'un enfant en train de convulser, ce qui change la nature de la question : il ne s'agit pas d'hygiène de code mais de la chaîne de sécurité clinique décrite dans nos [garde-fous d'IA en service public](/blog/garde-fous-ia-service-public).

## Les barrières, et celles qui n'ont pas de réparation

La correction automatique exécute les mêmes contrôles que l'intégration continue. Toutes les barrières ne se valent pas du point de vue de la réparation.

| Barrière | Ce qu'elle vérifie | Réparation automatique |
|---|---|---|
| Types | la cohérence des données manipulées | aucune |
| Style | la mise en forme et l'ordre des imports | mise en forme seule |
| Verrou d'inventaire | qu'aucune surface n'a disparu en silence | aucune |
| Migrations | qu'un déploiement reste applicable à chaud | aucune |
| Tests | que le comportement attendu tient | aucune |
| Dépendances | qu'aucune bibliothèque vulnérable n'entre | mise à jour dans la plage permise |

Deux réparations sur six, et le choix n'est pas arbitraire : ce sont les deux seules dont on peut démontrer qu'elles ne changent pas ce que le programme fait. La mise en forme réécrit ce qu'une règle déclare mécaniquement réparable — espacement, ordre, guillemets — sans toucher au flux d'exécution. La mise à jour de dépendance reste à l'intérieur des plages que le fichier de dépendances autorise déjà, donc ne modifie que le fichier de verrouillage.

Ce qui est explicitement exclu mérite d'être nommé : le passage à une version majeure. Une montée de version majeure pour fermer un signalement de sécurité est un changement de comportement déguisé en correctif, et elle appartient à une demande de fusion relue pour elle-même. L'épisode récent l'illustre : l'outil standard proposait de rétrograder une bibliothèque de génération de tableurs de trois versions majeures pour fermer un signalement que la plateforme ne peut pas atteindre, faute de lire le moindre fichier d'archive. La **dette de sécurité** se solde en lisant les signalements, pas en appliquant leur remède par réflexe.

## Comment la correction automatique s'empêche-t-elle d'aller trop loin ?

C'est le point de conception qui compte, et il est simple : après avoir lancé une réparation, la correction automatique **relit le diff qu'elle vient de produire**.

Si ce diff touche un fichier de la couche de sécurité déterministe — les douze fichiers dont l'inventaire verrouillé garde l'empreinte, où vivent le calcul de risque, l'aiguillage des signes de danger, le moteur de protocoles, les rôles et la double authentification — la réparation est annulée en totalité. De même si le diff introduit une annotation permissive, une suppression de contrôle, un test sauté ou un seuil abaissé. L'annulation est totale et non partielle, parce qu'un retour en arrière partiel laisse un arbre que personne n'a raisonné.

La différence avec une approche naïve est qu'ici la garantie ne dépend pas du bon comportement de l'outil de mise en forme ni du choix de version fait par le gestionnaire de paquets. Elle dépend de la lecture du résultat, ce qui est la seule chose qu'on puisse vérifier. Le [cadre de développement logiciel sécurisé du NIST](https://csrc.nist.gov/) formule la même exigence autrement : automatiser le contrôle d'une classe de défaut plutôt que compter sur la vigilance au cas par cas.

### Une réparation qui ne ferme pas sa barrière est annulée

Dernière règle, moins évidente : si la réparation a produit un diff acceptable mais que la barrière reste rouge, elle est également annulée. Une demi-correction dans une demande de fusion est pire qu'un échec franc, parce qu'elle donne l'impression que le sujet a été traité.

## L'inventaire verrouillé, et pourquoi il se déclare à la main

Le verrou d'inventaire est une liste de tout ce que la plateforme expose : tables, routes, rôles, permissions, agents, étapes du planificateur, objectifs de service, langues, documents. Son utilité est l'inverse de celle d'un test. Les tests prouvent que ce qui existe se comporte correctement ; aucun ne remarque qu'une chose a cessé d'exister. Une route supprimée, une permission retirée d'un rôle, une étape du planificateur disparue, une langue sortie de la liste : chacune laisse la suite entière au vert et la plateforme silencieusement plus petite.

Déclarer une dérive revient donc à dire « cet ajout ou cette suppression était voulu ». C'est une affirmation humaine, et c'est exactement l'information que le verrou produit. Un correcteur capable de la produire lui-même transformerait le verrou en formalité — raison pour laquelle la commande de déclaration existe et reste volontairement hors de portée de l'outil.

L'épreuve a eu lieu dès la première exécution réelle. L'outil venait d'ajouter ses propres fichiers au dépôt, ce qui constituait une dérive d'inventaire. Il a refusé de la déclarer et l'a transmise à une personne, avec le motif. Une automatisation qui refuse de se faciliter la tâche est, dans ce domaine, la seule qui mérite des droits d'écriture.

### Le coût d'une barrière mal placée

Toute barrière a un prix, et il se paie en confiance plutôt qu'en temps machine. Une barrière qui signale trop souvent à tort finit contournée : l'équipe apprend à ajouter le commentaire de désactivation sans lire, et la règle devient du bruit que l'on traverse. Une barrière trop permissive, à l'inverse, donne une assurance qu'elle ne couvre pas.

Le programme a rencontré les deux cas pendant la mise au point de cet outil. Une règle cherchant les annotations permissives signalait d'abord les paragraphes de commentaire qui **expliquent** pourquoi il ne faut pas en écrire — un faux positif dont la correction naturelle aurait été de supprimer l'explication, c'est-à-dire la chose la plus utile du fichier. Une autre vérification acceptait un contrôle de sécurité mis en commentaire, parce qu'elle cherchait un texte au lieu de chercher du code exécuté : une garde qui ne se déclenche pas est pire que pas de garde, puisqu'elle affirme en plus que quelque chose est vérifié.

Les deux ont été corrigées en lisant le code débarrassé de ses commentaires, et en vérifiant ensuite qu'elles se déclenchent bien lorsqu'on réintroduit volontairement le défaut. C'est la règle générale : une barrière dont on n'a jamais constaté le déclenchement n'est pas une barrière.

## L'outil comme surface d'attaque

Une automatisation disposant d'un droit d'écriture sur un dépôt est une cible, et une automatisation qui exécuterait du code provenant d'une demande de fusion extérieure est une compromission de la chaîne d'approvisionnement : le déclencheur concerné exécute le flux du dépôt avec le code d'un contributeur extérieur **et les secrets du dépôt**, ce qui signifie que quiconque peut ouvrir une demande peut exécuter des commandes au nom du projet. Ce motif figure parmi les défaillances de configuration recensées par le [Top 10 des risques applicatifs de l'OWASP](https://owasp.org/Top10/).

Trois décisions en découlent, chacune vérifiée par un test :

- La correction automatique ne se déclenche que sur un horaire ou à la demande, jamais sur une contribution extérieure.
- Les droits accordés permettent d'ouvrir une demande de fusion et une demande de suivi. Rien de plus : aucune fusion, aucun déploiement.
- Toute réparation arrive sous forme de proposition. Rien n'atteint la branche principale sans qu'une personne l'ait lue.

## Pourquoi une personne reste au bout de la chaîne

Il serait possible, techniquement, de laisser la correction automatique fusionner ses propres propositions quand toutes les barrières sont vertes. Le programme ne le fait pas, pour une raison qui n'est pas la méfiance envers l'outil.

Une barrière verte signifie qu'aucun des contrôles écrits n'a échoué. Elle ne signifie pas que le changement est bon : elle signifie que personne n'avait écrit de contrôle pour le cas présent. La **revue de code** humaine existe précisément pour ce reste — pour l'erreur que nul n'avait anticipée, et qui n'a donc pas de test. Supprimer la lecture humaine au motif que les contrôles passent revient à confondre « rien n'a été détecté » avec « rien n'a eu lieu », qui est la confusion dont toutes les régressions silencieuses se nourrissent.

Le volume ne justifie pas non plus la fusion automatique : une mise en forme et une mise à jour de verrouillage par jour représentent quelques minutes de lecture, pas une charge. Et la proposition arrive déjà accompagnée de son rapport, ce qui rend cette lecture rapide.

### Et la dette qui ne se répare pas toute seule

Une partie de la **dette de sécurité** ne relève d'aucune réparation mécanique : une portée d'autorisation incomplète, une borne qui n'en est pas une, un contrôle désactivé par un appel oublié. Ces défauts ne violent aucune règle de style et ne font échouer aucun type. Ils ne se trouvent qu'en relisant le système avec une intention adverse, et c'est l'objet d'un exercice distinct.

C'est pourquoi le programme ne présente pas ses barrières comme une garantie de sécurité. Elles empêchent la qualité de régresser sans qu'on le voie ; elles ne découvrent rien. La distinction est la même qu'entre un détecteur de fumée et une inspection électrique : le premier est indispensable, il ne remplace pas la seconde.

## Ce que cela produit, et ce que cela ne produit pas

Ce que la correction automatique produit : les défauts mécaniques se ferment sans occuper personne, et ceux qui demandent un jugement arrivent avec leur diagnostic, rassemblés dans une seule demande de suivi plutôt que dispersés dans des notifications. La **revue de code** humaine se concentre alors sur ce qui en vaut la peine.

Ce que la correction automatique ne produit pas : la découverte de failles. Elle exécute des barrières ; elle ne cherche rien. La recherche relève de l'analyse de sécurité du code, du scanner d'image, de l'audit de dépendances et surtout de la [revue de sécurité conduite à la main](/blog/revue-securite-vulnerabilites-corrigees), qui a trouvé dix faiblesses dans un code franchissant déjà toutes ces barrières sans erreur. Aucun de ces dispositifs ne remplace un test d'intrusion indépendant, qui n'a pas encore été conduit.

C'est la même division du travail que celle décrite dans l'[orchestration d'une interaction en dix étapes](/blog/orchestration-interaction-dix-etapes) et dans l'[exercice de restauration des sauvegardes](/blog/exercice-restauration-sauvegarde) : la machine fait ce qui est déterministe et vérifiable, la personne décide de ce qui demande un jugement, et la frontière entre les deux est écrite plutôt que supposée. Les engagements correspondants figurent dans la [gouvernance du programme](/gouvernance).
