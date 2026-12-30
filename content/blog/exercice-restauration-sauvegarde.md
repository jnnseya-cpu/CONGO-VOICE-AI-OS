---
slug: exercice-restauration-sauvegarde
title: "Exercice de restauration : la sauvegarde qui mentait"
description: "L'exercice de restauration du programme aurait annoncé une réussite en omettant ses propres vérifications. Le défaut a été trouvé avant d'en avoir besoin."
lang: fr
category: Sécurité et gouvernance
cluster: gouvernance
pillar: false
publishedAt: 2026-12-30
updatedAt: 2026-12-30
author: Direction technique CONGO VOICE AI OS
authorRole: continuité et reprise après incident
reviewer: Comité de revue clinique (en cours de constitution)
reviewerRole: relecture des conséquences cliniques d'une interruption
keywords: [exercice de restauration, sauvegarde vérifiée, objectif de temps de reprise, continuité de service, intégrité des données]
entities: [PostgreSQL, instance de restauration, empreinte de chaîne d'audit, comptage de lignes, fenêtre de récupération, migration]
tags: [Sécurité, Gouvernance, Continuité, Preuve, RDC]
imageAlt: "Déroulé d'un exercice de restauration : sauvegarde du jour, instance de copie, vérifications de lecture, puis suppression de la copie"
takeaways:
  - "Une sauvegarde qui n'a jamais été restaurée est une hypothèse, pas une sauvegarde : ses modes de défaillance ressemblent tous à une sauvegarde qui fonctionne."
  - "L'exercice de restauration du programme interrogeait une table qui n'existe pas, et aurait annoncé une réussite avec ses comptages manquants."
  - "La cause n'était pas la faute de frappe mais le fait que l'outil de ligne de commande renvoie un succès après une erreur de requête, ce qui neutralisait la garde du script."
  - "La moitié vérifiable de l'exercice a été exécutée contre un vrai PostgreSQL et la vraie migration ; la restauration en nuage reste à faire et le programme le dit."
faq:
  - q: "Pourquoi un exercice de restauration, si les sauvegardes sont automatiques ?"
  - a: "Parce que l'automatisme garantit que la sauvegarde est prise, pas qu'elle est lisible. Les défaillances qu'une sauvegarde non restaurée dissimule se ressemblent toutes vues de l'extérieur : une sauvegarde d'une base vide, une restauration qui réclame une option que personne ne connaît, un schéma que l'application courante ne sait plus lire. Chacune a l'apparence d'une sauvegarde valide jusqu'au matin où l'on en a besoin."
  - q: "Qu'est-ce que l'exercice a trouvé exactement ?"
  - a: "Le script de restauration comptait les lignes d'une table nommée au singulier alors qu'elle porte un nom au pluriel. La requête échouait donc, mais l'outil de ligne de commande renvoie par défaut un code de succès après une erreur de requête : la garde du script, qui devait transformer une copie illisible en échec déclaré, ne se déclenchait pas. Le script serait passé à la suite, aurait affiché un temps de reprise mesuré, et un opérateur aurait consigné une réussite alors que la seule vérification prouvant que la sauvegarde n'est pas celle d'une base vide n'avait rien produit."
  - q: "Comment peut-on tester une restauration sans toucher à la production ?"
  - a: "La restauration va dans une instance distincte, portant un nom distinct, créée pour l'occasion et supprimée à la fin. L'instance vivante n'est ni arrêtée, ni basculée, ni modifiée : elle est seulement lue. C'est une contrainte du script lui-même, vérifiée par un test, et non une consigne laissée à la discipline de l'opérateur."
  - q: "Le temps de reprise annoncé est-il mesuré ou estimé ?"
  - a: "Estimé, et le programme l'écrit ainsi. L'objectif de temps de reprise inscrit dans le dossier de lancement reste une intention tant que la restauration complète n'a pas été chronométrée sur l'infrastructure réelle, ce qui demande le projet en nuage et figure sur la liste des actions humaines. Ce qui a changé, c'est qu'au moment où quelqu'un lancera cet exercice, une copie lisible sera déclarée lisible et une copie illisible sera déclarée illisible."
  - q: "Que vérifie l'exercice au-delà du fait que la base s'ouvre ?"
  - a: "Les comptages des tables qui comptent, la complétude du schéma, la présence de la comptabilité des migrations, la fenêtre temporelle effectivement récupérée, le fait que les cas escaladés le sont restés, et deux contrôles d'intégrité référentielle — des cas pointant vers des échanges absents, des fichiers audio référencés mais manquants. Une restauration qui rend une table de comptes vide est une restauration réussie de rien du tout."
sources:
  - label: "PostgreSQL — documentation sur la sauvegarde et la restauration"
  - url: "https://www.postgresql.org/docs/current/backup.html"
  - label: "NIST — Contingency Planning Guide for Federal Information Systems (SP 800-34)"
  - url: "https://csrc.nist.gov/"
related: [journal-audit-chaine-verifiable, mode-degrade-securite-sans-reseau, objectifs-de-service-percentiles]
---

Il existe une phrase que toutes les équipes techniques connaissent et que peu vérifient : une sauvegarde qui n'a jamais été restaurée n'est pas une sauvegarde, c'est une hypothèse. Le programme a conduit cette vérification en décembre 2026, et l'**exercice de restauration** a trouvé un défaut dans l'exercice lui-même. Le script censé prouver qu'une copie de secours est lisible aurait annoncé une réussite alors que sa vérification principale n'avait rien produit. Voici ce que cela veut dire, et pourquoi c'est une bonne nouvelle plutôt qu'une mauvaise.

## Ce qu'une sauvegarde non restaurée dissimule

L'instance de base de données du pilote prend une sauvegarde quotidienne et dispose de la récupération à un instant donné. Ces deux propriétés sont vraies, automatiques et vérifiables dans la console du fournisseur. Elles ne disent rien de ce qui compte.

Les modes de défaillance d'une **sauvegarde vérifiée** par personne se ressemblent tous vus de l'extérieur :

- une sauvegarde prise correctement d'une base qui s'était vidée la veille ;
- une restauration qui réclame une option, une version ou un privilège que l'équipe n'a pas ;
- un schéma restauré que la version applicative du jour ne sait plus lire ;
- une copie lisible dont la fenêtre temporelle s'arrête avant l'incident qu'on cherchait à réparer.

Dans les quatre cas, la console affiche une sauvegarde réussie. La différence n'apparaît qu'au moment où l'on tente de s'en servir, c'est-à-dire exactement au moment où l'on n'a pas le temps de découvrir un problème. C'est pourquoi la [documentation de PostgreSQL sur la sauvegarde et la restauration](https://www.postgresql.org/docs/current/backup.html) insiste sur l'essai périodique plutôt que sur la configuration seule.

## Le défaut trouvé, et pourquoi il était pire que sa cause

Le script d'exercice fait trois choses : il crée une instance de restauration distincte, il y restaure la dernière sauvegarde réussie, puis il lit la copie obtenue pour vérifier qu'elle contient quelque chose. C'est la troisième étape qui décide de la réussite ou de l'échec, et c'est celle-là qui était fausse.

La vérification comptait les lignes d'une table nommée au singulier, alors que la table porte depuis toujours un nom au pluriel. La requête échouait donc avec une erreur explicite.

Le défaut n'est pas là. Le défaut est que les six comptages forment une seule requête, et que l'outil de ligne de commande utilisé renvoie, par défaut, un code de **succès** après une erreur de requête. La garde du script — un test qui devait transformer « la copie n'a pas pu être lue » en « cet exercice a échoué » — ne se déclenchait donc jamais. Le script affichait l'erreur au passage, puis continuait, affichait un temps de reprise mesuré, et un opérateur consciencieux aurait consigné une réussite.

Autrement dit : l'**exercice de restauration** échouait dans la direction la plus dangereuse possible, celle où l'on croit avoir vérifié. L'en-tête du script avertissait pourtant, écrit des mois plus tôt : « une restauration qui rend une table de comptes vide est une restauration réussie de rien du tout ». Il l'aurait dissimulé.

### Mesuré plutôt que supposé

Le fournisseur en nuage n'étant pas accessible depuis l'environnement d'examen, la restauration elle-même ne pouvait pas être lancée. La moitié qui décide de la réussite, elle, le pouvait : un serveur PostgreSQL 16 a été monté localement, la vraie migration du programme y a été appliquée — soixante-neuf tables, sans erreur — et les requêtes de vérification ont été exécutées telles que le script les envoie.

| Étape | Avant correction | Après correction |
|---|---|---|
| Comptages des tables | une erreur, aucun chiffre | six comptages affichés |
| Code de sortie de l'outil | 0, donc « réussite » | 0 lorsque tout est lisible |
| Avec un nom de table faussé | 0, l'exercice continue | 3, l'exercice s'arrête |
| Conclusion affichée | temps de reprise, réussite | échec déclaré et localisé |

Deux corrections : le nom de la table, et l'activation de l'arrêt sur première erreur. La seconde est la vraie, parce qu'elle vaut pour tous les renommages futurs — un test vérifie désormais que chaque relation interrogée par l'exercice existe bien dans le schéma du programme, et que l'arrêt sur erreur reste activé.

## Ce que l'exercice vérifie réellement

Un exercice sérieux ne se contente pas de constater que la base s'ouvre. Celui-ci lit, dans la copie restaurée :

- les comptages des tables qui portent le service — comptes, échanges, cas, journal d'audit, notifications, fichiers ;
- la complétude du schéma, par le nombre de tables présentes ;
- la comptabilité des migrations, pour savoir si la copie est à jour du code ;
- l'échange le plus ancien et le plus récent, qui donnent la fenêtre réellement récupérée ;
- la répartition des cas par statut, pour vérifier que les cas escaladés le sont restés ;
- deux contrôles d'**intégrité des données** : des cas pointant vers des échanges absents, et des fichiers audio référencés par un échange mais manquants de la table des fichiers.

Ces deux derniers méritent un mot. Une restauration peut être techniquement complète et logiquement incohérente, si les tables n'ont pas été capturées au même instant. Sur cette plateforme, un cas sans l'échange qui l'a déclenché est un dossier d'escalade sans le motif de l'escalade : il ne se remarque pas dans un comptage, et il se remarque beaucoup au moment où un agent de santé l'ouvre.

## Ce qui reste à faire, nommé comme tel

La restauration complète n'a pas été exécutée. Créer l'instance, restaurer la sauvegarde, chronométrer l'opération : ces trois étapes demandent le projet en nuage et des identifiants que l'environnement d'examen ne possède pas. Elles figurent sur la liste des actions humaines du dossier de lancement, avec l'exercice de retour arrière du déploiement et la configuration de la supervision.

En conséquence, l'**objectif de temps de reprise** inscrit dans ce dossier reste une intention et non une mesure. Le programme préfère l'écrire ainsi plutôt que publier un chiffre confortable : un objectif de temps de reprise qui n'a jamais été chronométré est une promesse faite au nom de quelqu'un d'autre, en l'occurrence au nom de l'équipe qui sera de garde la nuit où il faudra le tenir.

Ce qui a changé est plus modeste et plus utile : le jour où cet exercice sera lancé pour de bon, il dira la vérité. Une copie lisible sera déclarée lisible, une copie illisible sera déclarée illisible, et le chiffre obtenu sera un chiffre.

## Perte acceptable et délai acceptable : deux chiffres, pas un

La planification de reprise confond souvent deux grandeurs qui n'ont rien à voir, et les confondre coûte cher le jour venu.

La **perte acceptable** répond à : combien de minutes de données accepte-t-on de perdre ? Elle est bornée par le rythme des sauvegardes et par la récupération à un instant donné. Avec une sauvegarde quotidienne seule, elle peut atteindre vingt-quatre heures ; avec la récupération à un instant donné activée, elle se compte en minutes. Sur cette plateforme, la différence est concrète : vingt-quatre heures de perte signifierait des escalades de signes de danger ouvertes la veille et disparues, c'est-à-dire des personnes qu'on avait promis de rappeler et dont il ne reste pas de trace.

Le **délai acceptable** répond à une autre question : combien de temps le service peut-il rester indisponible ? Il est dominé par la création de l'instance, pas par la restauration elle-même, ce qui surprend souvent. C'est ce délai que l'exercice chronomètre, et c'est celui qui reste non mesuré tant que l'exercice complet n'a pas tourné.

Les deux chiffres appellent des décisions différentes. Réduire la perte acceptable se fait en configurant la base. Réduire le délai acceptable se fait en préparant à l'avance l'instance de remplacement, ce qui coûte de l'argent tous les mois pour un événement qui n'arrivera peut-être jamais. C'est un arbitrage de programme, pas une décision technique, et il doit être pris avec les chiffres réels sous les yeux.

### Ce que le service fait pendant l'interruption

Une restauration, même rapide, laisse une fenêtre où la base n'est pas là. Le programme ne traite pas cette fenêtre comme un trou noir.

Les canaux téléphoniques continuent de répondre avec les scripts fixes d'urgence, qui ne dépendent d'aucune base : les signes de danger renvoient vers le centre de santé le plus proche, et ce message est le même, dans les cinq langues, qu'il y ait une base de données ou non. L'application web conserve sa file hors ligne et se synchronise au retour. Les notifications dues pendant la coupure ne sont pas perdues : le balayage programmé les reprend. Aucun de ces dispositifs ne remplace une base disponible, mais tous évitent qu'une panne d'infrastructure devienne un silence pour la personne qui appelle.

## La copie est supprimée à la fin, et c'est voulu

L'exercice efface l'instance de restauration lorsqu'il a fini, sauf demande explicite de la conserver pour inspection. Ce détail paraît administratif ; il est de sécurité.

Une copie restaurée contient exactement les mêmes données personnelles que la production : les enregistrements vocaux, les transcriptions, les numéros, les cas cliniques. Une instance de copie oubliée après un exercice est une seconde base de données complète, sans surveillance, sans rotation de clés, souvent sans les mêmes règles d'accès — c'est-à-dire la pire forme d'exposition, parce que personne ne se souvient qu'elle existe. Les durées de conservation décrites dans la [politique de confidentialité](/confidentialite) s'appliquent à la production ; elles ne peuvent pas s'appliquer à une copie dont l'existence n'est consignée nulle part.

Le mot de passe posé sur la copie pour la lire est tiré au hasard à chaque exercice et n'existe que le temps de celui-ci. Les identifiants de l'instance vivante ne sont ni lus, ni nécessaires, ni modifiés.

## Pourquoi la continuité de service se traite comme la sécurité

La méthode est la même que celle appliquée à la [revue de sécurité du programme](/blog/revue-securite-vulnerabilites-corrigees) : reproduire avant d'affirmer, mesurer plutôt que décrire, et vérifier qu'une barrière se déclenche en l'annulant volontairement. Une garde dont on n'a jamais constaté le déclenchement n'est pas une garde, c'est une intention — et c'est précisément ce qu'était celle de cet exercice.

La **continuité de service** relève de la même exigence que le [mode dégradé sans réseau](/blog/mode-degrade-securite-sans-reseau), que les [objectifs de service mesurés en percentiles](/blog/objectifs-de-service-percentiles) et que le [journal d'audit vérifiable](/blog/journal-audit-chaine-verifiable) : des propriétés qu'un tiers peut contrôler, et dont les manques sont nommés plutôt que tus. Le [cadre de planification de continuité du NIST](https://csrc.nist.gov/) formule la même règle — un plan non exercé n'est pas un plan.

Reste une question d'ordre pratique, souvent négligée : qui lance l'exercice, et à quelle fréquence. Un exercice de restauration conduit une fois à la mise en service puis jamais plus ne vaut guère mieux qu'aucun exercice, parce que le schéma évolue, les versions changent et les options du fournisseur aussi. La règle retenue par le programme est de le relancer après chaque changement de schéma significatif et, en dehors de cela, à intervalle régulier inscrit au calendrier d'exploitation — pas au bon vouloir de la personne qui y pense. Un exercice qui dépend de la mémoire de quelqu'un finit par dépendre de son départ.

Pour un ministère ou un bailleur, la question utile n'est donc pas « existe-t-il des sauvegardes ». Elle est : quand la dernière restauration a-t-elle été effectuée, qu'a-t-elle mesuré, et qu'a-t-elle trouvé. Les deux premières réponses du programme sont encore incomplètes. La troisième ne l'est pas, et elle est publiée ici. Les engagements correspondants figurent dans la [gouvernance du programme](/gouvernance) et dans sa [politique de confidentialité](/confidentialite), qui décrit ce que deviennent les données restaurées et pour combien de temps.
