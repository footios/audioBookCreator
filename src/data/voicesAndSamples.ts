import type { SampleText, StylePreset, VoiceOption } from "../types/tts";

export const VOICE_OPTIONS: VoiceOption[] = [
  {
    id: "Kore",
    greekName: "Ελένη",
    timbre: "Καθαρή, θερμή γυναικεία φωνή",
    bestFor: "Λογοτεχνία, δοκίμια και ήρεμη αφήγηση",
    previewLine:
      "Καλησπέρα σας. Ας διαβάσουμε μαζί το κείμενό σας με καθαρότητα και φυσικό ρυθμό.",
  },
  {
    id: "Charon",
    greekName: "Θεοχάρης",
    timbre: "Βαθιά, σταθερή ανδρική φωνή",
    bestFor: "Ντοκιμαντέρ, άρθρα γνώμης και ιστορικά κείμενα",
    previewLine:
      "Καλώς ήρθατε. Η φωνητική απόδοση δίνει βάθος, παύσεις και ρυθμό σε κάθε λέξη.",
  },
  {
    id: "Zephyr",
    greekName: "Γιώργος",
    timbre: "Φωτεινή, εκφραστική φωνή",
    bestFor: "Δημοσιογραφία, podcasts και σύγχρονα κείμενα",
    previewLine:
      "Γεια σας! Είμαι έτοιμος να ζωντανέψω τις σημειώσεις και τα άρθρα σας.",
  },
  {
    id: "Puck",
    greekName: "Γιάννης",
    timbre: "Ζωντανή, ευέλικτη φωνή",
    bestFor: "Διαλόγους, αφηγήσεις και εκπαιδευτικό υλικό",
    previewLine:
      "Ακούγεται υπέροχα! Ας μετατρέψουμε τις γραπτές ιδέες σε καθαρό λόγο.",
  },
  {
    id: "Fenrir",
    greekName: "Κώστας",
    timbre: "Επιβλητική, θεατρική φωνή",
    bestFor: "Ποίηση, μονόλογους και δραματική ανάγνωση",
    previewLine:
      "Κάθε πρόταση κουβαλά τη δική της ανάσα και τον δικό της εσωτερικό ρυθμό.",
  },
];

export const STYLE_PRESETS: StylePreset[] = [
  {
    id: "natural",
    label: "Φυσική αφήγηση",
    prompt: "Natural, warm, articulate Greek narrator with balanced pacing and clear pronunciation.",
    description: "Ισορροπημένος, καθημερινός και ευχάριστος ρυθμός",
  },
  {
    id: "literary",
    label: "Λογοτεχνική ανάγνωση",
    prompt: "Expressive, thoughtful literary audiobook narrator with gentle pauses and emotional nuance.",
    description: "Εκφραστικές παύσεις ιδανικές για διηγήματα και βιβλία",
  },
  {
    id: "journalistic",
    label: "Δημοσιογραφικό ύφος",
    prompt: "Clear, crisp, authoritative news and podcast anchor with steady cadence.",
    description: "Καθαρή άρθρωση για άρθρα, ειδήσεις και αναλύσεις",
  },
  {
    id: "calm",
    label: "Ήρεμη & χαλαρή",
    prompt: "Soft, unhurried, soothing voice with gentle warmth and relaxed rhythm.",
    description: "Αργός, γαλήνιος τόνος για στοχαστικά κείμενα",
  },
  {
    id: "theatrical",
    label: "Θεατρική ερμηνεία",
    prompt: "Dramatic, engaging stage reading with vivid emphasis and dynamic intonation.",
    description: "Έντονη χρωματική ποικιλία για μονολόγους και ποίηση",
  },
];

export const SAMPLE_TEXTS: SampleText[] = [
  {
    id: "aegean-dawn",
    title: "Το Χρώμα της Πρωινής Θάλασσας",
    category: "Λογοτεχνία",
    mode: "single",
    recommendedVoice: "Kore",
    recommendedStyleId: "literary",
    content: `Πριν ακόμη αγγίξει ο ήλιος τις κορυφές του νησιού, το λιμάνι διατηρεί εκείνη την ασημένια ησυχία που μοιάζει να αναβάλλει τον χρόνο. Τα σχοινιά των καϊκιών τρίζουν ανεπαίσθητα, ενώ η θάλασσα αναπνέει αργά πάνω στα βρεγμένα σκαλοπάτια της προβλήτας.

Κάθε τόπος έχει μια δική του φωνή, φτιαγμένη από μικρούς ήχους που συχνά προσπερνούμε μέσα στη βιασύνη της ημέρας. Όταν όμως σταθείς ακίνητος για λίγα λεπτά, η σιωπή ανοίγει χώρο και οι λέξεις αρχίζουν να ακούγονται καθαρότερα από ποτέ.`,
  },
  {
    id: "spoken-rhythm",
    title: "Η Τέχνη της Προφορικής Ανάγνωσης",
    category: "Δοκίμιο",
    mode: "single",
    recommendedVoice: "Charon",
    recommendedStyleId: "natural",
    content: `Όταν διαβάζουμε ένα κείμενο σιωπηλά, το βλέμμα συχνά τρέχει μπροστά από τη σκέψη, παραλείποντας τον ρυθμό που έκρυψε ο συγγραφέας ανάμεσα στα κόμματα και τις τελείες. Η φωνητική ανάγνωση επαναφέρει τη σωματικότητα του λόγου.

Μια σωστή παύση μπορεί να αλλάξει το βάρος μιας ολόκληρης πρότασης, μετατρέποντας μια απλή παρατήρηση σε ζωντανή εμπειρία ακρόασης.`,
  },
  {
    id: "culture-brief",
    title: "Νέα Έκθεση Ψηφιακών Αρχείων στην Αθήνα",
    category: "Επικαιρότητα",
    mode: "single",
    recommendedVoice: "Zephyr",
    recommendedStyleId: "journalistic",
    content: `Με μεγάλη προσέλευση εγκαινιάστηκε χθες το νέο ψηφιακό αναγνωστήριο στο κέντρο της πόλης, προσφέροντας ελεύθερη πρόσβαση σε περισσότερα από δώδεκα χιλιάδες σπάνια ηχητικά και έντυπα τεκμήρια του εικοστού αιώνα.

Οι επισκέπτες έχουν πλέον τη δυνατότητα όχι μόνο να μελετούν τα πρωτότυπα χειρόγραφα, αλλά και να ακούν αποκατεστημένες ηχογραφήσεις λογοτεχνών που διαβάζουν οι ίδιοι τα έργα τους.`,
  },
  {
    id: "podcast-dialogue",
    title: "Συζήτηση για τα Ηχητικά Βιβλία",
    category: "Διάλογος",
    mode: "dialogue",
    recommendedVoice: "Puck",
    recommendedStyleId: "natural",
    speakerA: "Ελένη",
    speakerB: "Νίκος",
    content: `Ελένη: Παρατήρησες πόσο διαφορετικά ακούγεται ένα κείμενο όταν το διαβάζει μια φωνή με φυσικές παύσεις;
Νίκος: Ναι, ειδικά όταν ακούς το βράδυ χωρίς να κοιτάς οθόνη. Σου δίνει την ελευθερία να φανταστείς τις εικόνες πιο ζωντανά.
Ελένη: Ακριβώς! Και δεν είναι μόνο για μυθιστορήματα. Ακόμη και μεγάλα άρθρα ή σημειώσεις μελέτης γίνονται πολύ πιο ξεκούραστα στην ακρόαση.`,
  },
];
