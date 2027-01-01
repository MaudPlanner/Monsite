/* Envoie l'email de confirmation avec le lien vers l'outil du Crash Test,
   via Resend (déjà utilisé par Maud pour les emails de connexion/accès
   de ses autres produits). Cet envoi est systématique.

   La case "parcours" (obligatoire côté formulaire) ajoute la contact à
   la liste Brevo "Crash Test - Parcours", qui déclenche la séquence mail.
   La case newsletter (facultative) l'ajoute en plus à la liste
   "Newsletter Maud Planner" (finalité RGPD distincte, voir
   v2/politique-de-confidentialite.html article 4-5).
   L'ajout à Brevo est best-effort : s'il échoue, la visiteuse reçoit
   quand même son accès à l'outil, on ne bloque jamais là-dessus.

   Variables d'environnement requises (Netlify → Site configuration →
   Environment variables — jamais commitées dans le dépôt) :
     RESEND_API_KEY            clé API Resend
     RESEND_SENDER_EMAIL       adresse expéditrice, validée dans Resend
     RESEND_SENDER_NAME        nom affiché de l'expéditrice (optionnel,
                                "Maud Planner" par défaut)
     BREVO_API_KEY             clé API Brevo (newsletter uniquement)
     BREVO_LIST_ID             ID de la liste Brevo "Newsletter Maud Planner"
     BREVO_LIST_ID_CRASHTEST   ID de la liste Brevo "Crash Test - Parcours"
                                (dédiée : c'est elle qui déclenche
                                l'automation Brevo des emails 3/4, pour ne
                                pas la déclencher pour tout inscrit à la
                                newsletter générale venu d'ailleurs)
*/

const URL_OUTIL = "https://crash-test-de-ta-journee.netlify.app";
const REGEX_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

exports.handler = async function (event) {
    if (event.httpMethod !== "POST") {
        return reponseErreur(405, "Méthode non autorisée.");
    }

    let donnees;
    try {
        donnees = JSON.parse(event.body || "{}");
    } catch (erreur) {
        return reponseErreur(400, "Requête invalide.");
    }

    const email = String(donnees.email || "").trim().toLowerCase();
    const prenom = String(donnees.prenom || "").trim();
    const parcours = Boolean(donnees.parcours);
    const newsletter = Boolean(donnees.newsletter);
    const leurre = String(donnees.site_web || "").trim();

    // Honeypot : un robot qui remplit tous les champs se fait piéger ici.
    // On répond succès sans rien envoyer, pour ne pas l'aider à s'adapter.
    if (leurre) {
        return reponseSucces();
    }

    if (!email || !REGEX_EMAIL.test(email)) {
        return reponseErreur(400, "Adresse email invalide.");
    }

    const cleApi = process.env.RESEND_API_KEY;
    const senderEmail = process.env.RESEND_SENDER_EMAIL;
    const senderName = process.env.RESEND_SENDER_NAME || "Maud Planner";

    if (!cleApi || !senderEmail) {
        console.error("Configuration Resend manquante : RESEND_API_KEY et/ou RESEND_SENDER_EMAIL absents des variables d'environnement Netlify.");
        return reponseErreur(500, "Le service est momentanément indisponible.");
    }

    try {
        const reponseEnvoi = await fetch("https://api.resend.com/emails", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Authorization: "Bearer " + cleApi
            },
            body: JSON.stringify({
                from: senderName + " <" + senderEmail + ">",
                to: [email],
                subject: "Ton accès au Crash Test de ta journée",
                html: construireEmail(prenom)
            })
        });

        if (!reponseEnvoi.ok) {
            const detailErreur = await reponseEnvoi.text();
            console.error("Erreur Resend :", reponseEnvoi.status, detailErreur);
            return reponseErreur(502, "Impossible d'envoyer ton accès pour le moment.");
        }
    } catch (erreur) {
        console.error("Erreur réseau vers Resend :", erreur);
        return reponseErreur(502, "Impossible d'envoyer ton accès pour le moment.");
    }

    if (parcours || newsletter) {
        await inscrireBrevo(email, prenom, parcours, newsletter);
    }

    return reponseSucces();
};

async function inscrireBrevo(email, prenom, parcours, newsletter) {
    const cleApiBrevo = process.env.BREVO_API_KEY;
    const idListe = process.env.BREVO_LIST_ID;
    const idListeCrashTest = process.env.BREVO_LIST_ID_CRASHTEST;

    if (!cleApiBrevo) {
        console.error("BREVO_API_KEY absent des variables d'environnement Netlify : contact non ajoutée à Brevo.");
        return;
    }

    // Liste "Crash Test - Parcours" : déclenche la séquence mail, pour
    // toutes celles qui ont coché la case obligatoire. Liste newsletter :
    // seulement si la case facultative est cochée.
    const listIds = [];
    if (parcours) {
        if (idListeCrashTest) {
            listIds.push(Number(idListeCrashTest));
        } else {
            console.error("BREVO_LIST_ID_CRASHTEST absent des variables d'environnement Netlify : la séquence Crash Test ne se déclenchera pas.");
        }
    }
    if (newsletter && idListe) {
        listIds.push(Number(idListe));
    }
    if (listIds.length === 0) {
        return;
    }

    try {
        const reponseBrevo = await fetch("https://api.brevo.com/v3/contacts", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Accept: "application/json",
                "api-key": cleApiBrevo
            },
            body: JSON.stringify({
                email: email,
                attributes: prenom ? { PRENOM: prenom } : {},
                listIds: listIds,
                updateEnabled: true
            })
        });

        if (!reponseBrevo.ok) {
            const detailErreur = await reponseBrevo.text();
            console.error("Erreur Brevo (ajout aux listes) :", reponseBrevo.status, detailErreur);
        }
    } catch (erreur) {
        console.error("Erreur réseau vers Brevo :", erreur);
    }
}

function reponseSucces() {
    return {
        statusCode: 200,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ok: true })
    };
}

function reponseErreur(statusCode, message) {
    return {
        statusCode: statusCode,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ok: false, message: message })
    };
}

function construireEmail(prenom) {
    const bonjour = prenom ? "Bonjour " + prenom + "," : "Bonjour,";
    return (
        '<div style="font-family: Arial, sans-serif; color: #22303f; max-width: 480px; margin: 0 auto;">' +
        "<p>" + bonjour + "</p>" +
        "<p>Voici le lien vers le Crash Test de ta journée, pour y revenir quand tu veux :</p>" +
        '<p style="text-align: center; margin: 1.5rem 0;">' +
        '<a href="' + URL_OUTIL + '" style="background-color: #e18b22; color: #22303f; text-decoration: none; font-weight: bold; padding: 0.9rem 1.75rem; border-radius: 999px; display: inline-block;">Ouvrir le Crash Test</a>' +
        "</p>" +
        "<p>À bientôt,<br>Maud</p>" +
        "</div>"
    );
}
