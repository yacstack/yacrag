<?php
// Seeds the local test Moodle with demo courses and sets up web service access for the yacRag moodle connector.
// Run: docker compose -f docker-compose.moodle.yml exec moodle php /opt/seed/seed.php
// Safe to run again: existing courses are kept, the token is reused.
define('CLI_SCRIPT', true);
require('/var/www/html/config.php');
require_once($CFG->libdir . '/testing/generator/lib.php');
require_once($CFG->libdir . '/pdflib.php');
require_once($CFG->dirroot . '/course/lib.php');
require_once($CFG->dirroot . '/webservice/lib.php');

\core\session\manager::set_user(get_admin());
$gen = new testing_data_generator();
$sys = context_system::instance();

function pdf_bytes(string $title, string $html): string {
    $pdf = new pdf();
    $pdf->SetTitle($title);
    $pdf->setPrintHeader(false);
    $pdf->setPrintFooter(false);
    $pdf->AddPage();
    $pdf->writeHTML('<h1>' . s($title) . '</h1>' . $html);
    return $pdf->Output('', 'S');
}

/** A draft area with these files (name => content), for resource and folder. */
function draft(array $files): int {
    global $USER;
    $fs = get_file_storage();
    $itemid = file_get_unused_draft_itemid();
    foreach ($files as $name => $content) {
        $path = '/';
        if (str_contains($name, '/')) {
            $path = '/' . dirname($name) . '/';
            $name = basename($name);
        }
        $fs->create_file_from_string(['component' => 'user', 'filearea' => 'draft', 'contextid' => context_user::instance($USER->id)->id,
            'itemid' => $itemid, 'filepath' => $path, 'filename' => $name], $content);
    }
    return $itemid;
}

function name_sections(stdClass $course, array $names): void {
    global $DB;
    foreach ($names as $i => $name) {
        $section = $DB->get_record('course_sections', ['course' => $course->id, 'section' => $i + 1], '*', MUST_EXIST);
        course_update_section($course, $section, ['name' => $name]);
    }
}

function user(testing_data_generator $gen, string $username, string $first, string $last): stdClass {
    global $DB;
    return $DB->get_record('user', ['username' => $username]) ?: $gen->create_user(['username' => $username, 'firstname' => $first,
        'lastname' => $last, 'email' => "$username@example.com", 'password' => 'Demo-1234']);
}

// --- Web services ------------------------------------------------------------------------------------------------
set_config('enablewebservices', 1);
set_config('webserviceprotocols', 'rest');

$sync = user($gen, 'kb-sync', 'KB', 'Sync');
$trainer = user($gen, 'trainer', 'Tom', 'Trainer');
$anna = user($gen, 'anna', 'Anna', 'Beispiel');
$ben = user($gen, 'ben', 'Ben', 'Muster');

$roleid = $DB->get_field('role', 'id', ['shortname' => 'wsuser']);
if (!$roleid) {
    $roleid = create_role('Web service user', 'wsuser', 'May call web services over REST');
    set_role_contextlevels($roleid, [CONTEXT_SYSTEM]);
}
assign_capability('webservice/rest:use', CAP_ALLOW, $roleid, $sys->id, true);
role_assign($roleid, $sync->id, $sys->id);

$service = $DB->get_record('external_services', ['shortname' => 'yacrag']);
if (!$service) {
    $id = $DB->insert_record('external_services', (object) ['name' => 'yacRag', 'shortname' => 'yacrag', 'enabled' => 1,
        'restrictedusers' => 1, 'downloadfiles' => 1, 'uploadfiles' => 0, 'timecreated' => time()]);
    $service = $DB->get_record('external_services', ['id' => $id]);
}
$functions = ['core_webservice_get_site_info', 'core_course_get_contents', 'core_enrol_get_users_courses',
    'core_course_get_courses_by_field', 'mod_forum_get_forums_by_courses', 'mod_forum_get_forum_discussions',
    'mod_forum_get_discussion_posts'];
foreach ($functions as $fn) {
    if (!$DB->record_exists('external_services_functions', ['externalserviceid' => $service->id, 'functionname' => $fn])) {
        $DB->insert_record('external_services_functions', (object) ['externalserviceid' => $service->id, 'functionname' => $fn]);
    }
}
if (!$DB->record_exists('external_services_users', ['externalserviceid' => $service->id, 'userid' => $sync->id])) {
    $DB->insert_record('external_services_users', (object) ['externalserviceid' => $service->id, 'userid' => $sync->id,
        'timecreated' => time()]);
}
$token = $DB->get_field('external_tokens', 'token', ['externalserviceid' => $service->id, 'userid' => $sync->id]);
if (!$token) {
    $token = \core_external\util::generate_token(EXTERNAL_TOKEN_PERMANENT, $service, $sync->id, $sys, 0, '', 'yacRag');
}

// --- Courses -----------------------------------------------------------------------------------------------------
if ($DB->record_exists('course', ['shortname' => 'AS-101'])) {
    echo "Courses exist already, skipped.\n";
} else {
    $category = $DB->get_record('course_categories', ['idnumber' => 'acme-training'])
        ?: $gen->create_category(['name' => 'Acme Schulungen', 'idnumber' => 'acme-training']);
    $internal = $DB->get_record('course_categories', ['idnumber' => 'acme-internal'])
        ?: $gen->create_category(['name' => 'Intern', 'idnumber' => 'acme-internal']);
    $page = $gen->get_plugin_generator('mod_page');
    $book = $gen->get_plugin_generator('mod_book');
    $forum = $gen->get_plugin_generator('mod_forum');

    // 1. Occupational safety.
    $c1 = $gen->create_course(['fullname' => 'Arbeitssicherheit in der Fertigung', 'shortname' => 'AS-101',
        'category' => $category->id, 'numsections' => 3, 'summary' => 'Pflichtunterweisung für alle Mitarbeitenden in Halle 1 bis 4.']);
    name_sections($c1, ['Grundlagen', 'Flurförderzeuge', 'Notfälle']);
    $gen->create_module('label', ['course' => $c1->id, 'section' => 1, 'intro' =>
        '<p>Die Unterweisung ist jährlich zu wiederholen. Ansprechpartner ist die Fachkraft für Arbeitssicherheit, Durchwahl 2150.</p>']);
    $page->create_instance(['course' => $c1->id, 'section' => 1, 'name' => 'Persönliche Schutzausrüstung', 'content' =>
        '<h2>Pflicht in allen Fertigungshallen</h2><ul><li>Sicherheitsschuhe S3</li><li>Schutzbrille an Dreh- und Fräsmaschinen</li>'
        . '<li>Gehörschutz ab 80 dB(A), in Halle 3 immer</li><li>Schnittschutzhandschuhe beim Umgang mit Blechen</li></ul>'
        . '<p>Defekte Schutzausrüstung wird im Lager 2 kostenlos getauscht. Besucher erhalten Brille und Überschuhe am Empfang.</p>']);
    $gen->create_module('resource', ['course' => $c1->id, 'section' => 2, 'name' => 'Unterweisung Gabelstapler',
        'files' => draft(['Unterweisung-Gabelstapler.pdf' => pdf_bytes('Unterweisung Gabelstapler',
            '<p>Gabelstapler dürfen nur mit gültigem Fahrausweis gefahren werden. Der Ausweis wird nach der Schulung durch '
            . 'die Werksfeuerwehr ausgestellt und gilt drei Jahre.</p><h2>Vor Fahrtantritt</h2><ol><li>Sichtprüfung der Gabeln '
            . 'und Ketten</li><li>Bremse und Hupe prüfen</li><li>Batterieladung mindestens 30 Prozent</li></ol>'
            . '<h2>Höchstgeschwindigkeit</h2><p>In Hallen gilt Schrittgeschwindigkeit (6 km/h), auf dem Außengelände 10 km/h. '
            . 'Lasten werden immer bergseitig transportiert.</p>')])]);
    $b1 = $book->create_instance(['course' => $c1->id, 'section' => 3, 'name' => 'Notfallhandbuch']);
    $book->create_chapter(['bookid' => $b1->id, 'title' => 'Brand', 'content' =>
        '<p>Feuermelder betätigen, Notruf 112 und intern 2222 wählen. Sammelplatz für Halle 1 und 2 ist Parkplatz Nord, '
        . 'für Halle 3 und 4 die Wiese am Tor 2.</p>']);
    $book->create_chapter(['bookid' => $b1->id, 'title' => 'Arbeitsunfall', 'content' =>
        '<p>Ersthelfer rufen (Liste an jeder Hallentür), Unfallstelle sichern. Jeder Unfall wird innerhalb von 24 Stunden '
        . 'im Unfallbuch beim Meister eingetragen, auch ohne Ausfallzeit.</p>']);
    $book->create_chapter(['bookid' => $b1->id, 'title' => 'Gefahrstoffaustritt', 'content' =>
        '<p>Bereich räumen, Bindemittel aus dem roten Notfallschrank verwenden. Kühlschmierstoff ist kein Gefahrstoff, '
        . 'Hydrauliköl und Härtesalz schon.</p>']);
    $book->create_chapter(['bookid' => $b1->id, 'title' => 'Entwurf: neue Alarmkette', 'hidden' => 1, 'content' =>
        '<p>Noch nicht freigegeben.</p>']);
    $f1 = $forum->create_instance(['course' => $c1->id, 'section' => 1, 'name' => 'Fragen zur Arbeitssicherheit']);
    $d = $forum->create_discussion(['course' => $c1->id, 'forum' => $f1->id, 'userid' => $anna->id,
        'name' => 'Gehörschutz in Halle 2?', 'message' => '<p>Brauchen wir in Halle 2 auch dauerhaft Gehörschutz?</p>']);
    $forum->create_post(['discussion' => $d->id, 'parent' => $d->firstpost, 'userid' => $trainer->id, 'subject' => 'Re: Gehörschutz in Halle 2?',
        'message' => '<p>Nur an der Stanze, dort liegt der Pegel bei 86 dB(A). Der Bereich ist gelb markiert.</p>']);

    // 2. Machine operation.
    $c2 = $gen->create_course(['fullname' => 'CNC-Fräszentrum FZ-500 bedienen', 'shortname' => 'FZ-500',
        'category' => $category->id, 'numsections' => 3, 'summary' => 'Bedienung, Wartung und Störungsbehebung am Fräszentrum FZ-500.']);
    name_sections($c2, ['Einrichten', 'Wartung', 'Störungen']);
    $page->create_instance(['course' => $c2->id, 'section' => 1, 'name' => 'Maschine einrichten', 'content' =>
        '<ol><li>Hauptschalter ein, Referenzfahrt aller Achsen starten.</li><li>Werkzeuge im Magazin prüfen: Platz 1 bis 24, '
        . 'Werkzeuglängen aus dem Voreinstellgerät übernehmen.</li><li>Nullpunkt mit dem 3D-Taster setzen (G54).</li>'
        . '<li>Programm im Einzelsatz mit 25 Prozent Eilgang einfahren.</li></ol>']);
    $gen->create_module('resource', ['course' => $c2->id, 'section' => 2, 'name' => 'Wartungsplan FZ-500',
        'files' => draft(['Wartungsplan-FZ-500.pdf' => pdf_bytes('Wartungsplan FZ-500',
            '<table border="1" cellpadding="4"><tr><th>Intervall</th><th>Aufgabe</th></tr>'
            . '<tr><td>täglich</td><td>Späne entfernen, Kühlschmierstoff-Konzentration prüfen (Soll 6 bis 8 Prozent)</td></tr>'
            . '<tr><td>wöchentlich</td><td>Spindelkonus reinigen, Hydraulikdruck ablesen (Soll 60 bar)</td></tr>'
            . '<tr><td>alle 500 Stunden</td><td>Zentralschmierung auffüllen, Fett Typ K2K</td></tr>'
            . '<tr><td>jährlich</td><td>Kugelgewindetriebe vermessen, Service durch den Hersteller</td></tr></table>')])]);
    $gen->create_module('folder', ['course' => $c2->id, 'section' => 2, 'name' => 'Checklisten',
        'files' => draft([
            'Schichtuebergabe.txt' => "Checkliste Schichtübergabe FZ-500\n- Laufende Aufträge und Stückzahl notieren\n"
                . "- Werkzeugbruch melden und im Magazin sperren\n- Späneförderer leeren\n- Offene Störungen ins Schichtbuch\n",
            'Werkzeugwechsel.txt' => "Checkliste Werkzeugwechsel\n- Maschine im Einrichtbetrieb\n- Spannzange auf Verschleiß prüfen\n"
                . "- Werkzeuglänge neu vermessen\n- Probelauf ohne Werkstück\n",
        ])]);
    $b2 = $book->create_instance(['course' => $c2->id, 'section' => 3, 'name' => 'Fehlercodes']);
    $book->create_chapter(['bookid' => $b2->id, 'title' => 'E-102 Spindelüberlast', 'content' =>
        '<p>Ursache meist stumpfes Werkzeug oder zu hoher Vorschub. Vorschub um 20 Prozent senken, Werkzeug prüfen. '
        . 'Tritt der Fehler dreimal pro Schicht auf, Instandhaltung rufen (Durchwahl 2300).</p>']);
    $book->create_chapter(['bookid' => $b2->id, 'title' => 'E-215 Kühlmitteldruck zu niedrig', 'content' =>
        '<p>Filter am Kühlmitteltank verstopft oder Füllstand unter Minimum. Filter wechseln (Ersatzteil KF-40), '
        . 'Kühlschmierstoff nachfüllen, Maschine mit Reset quittieren.</p>']);
    $book->create_chapter(['bookid' => $b2->id, 'title' => 'E-330 Türverriegelung', 'content' =>
        '<p>Die Schutztür meldet keinen Verschluss. Tür ganz schließen und Sensor auf Späne prüfen. Die Verriegelung '
        . 'darf niemals überbrückt werden.</p>']);
    $f2 = $forum->create_instance(['course' => $c2->id, 'section' => 3, 'name' => 'Erfahrungen an der Maschine']);
    $d = $forum->create_discussion(['course' => $c2->id, 'forum' => $f2->id, 'userid' => $ben->id,
        'name' => 'E-215 trotz neuem Filter', 'message' => '<p>Nach dem Filterwechsel kommt E-215 immer noch. Was noch?</p>']);
    $forum->create_post(['discussion' => $d->id, 'parent' => $d->firstpost, 'userid' => $trainer->id, 'subject' => 'Re: E-215 trotz neuem Filter',
        'message' => '<p>Dann die Pumpe entlüften: Entlüftungsschraube an der Pumpe zwei Umdrehungen öffnen, bis Kühlmittel '
        . 'ohne Blasen austritt.</p>']);

    // 3. Quality management, with a hidden activity that must not be indexed.
    $c3 = $gen->create_course(['fullname' => 'Qualitätsmanagement nach ISO 9001', 'shortname' => 'QM-200',
        'category' => $category->id, 'numsections' => 2, 'summary' => 'Prozesse und Prüfanweisungen der Qualitätssicherung.']);
    name_sections($c3, ['Reklamationen', 'Prüfung']);
    $page->create_instance(['course' => $c3->id, 'section' => 1, 'name' => 'Reklamationsprozess (8D)', 'content' =>
        '<p>Jede Kundenreklamation wird als 8D-Report bearbeitet. D1 Team bilden, D2 Problem beschreiben, D3 Sofortmaßnahme '
        . 'innerhalb von 24 Stunden, D4 Ursache, D5 Abstellmaßnahme, D6 Umsetzung, D7 Vorbeugung, D8 Abschluss. '
        . 'Der Kunde erhält den D3-Stand spätestens nach zwei Arbeitstagen.</p>']);
    $gen->create_module('resource', ['course' => $c3->id, 'section' => 2, 'name' => 'Prüfanweisung Antriebswellen',
        'files' => draft(['Pruefanweisung-Antriebswellen.pdf' => pdf_bytes('Prüfanweisung Antriebswellen',
            '<p>Stichprobe: 5 Teile je Los, bei Erstmuster 100 Prozent.</p><ul><li>Durchmesser 25 h6: Bügelmessschraube</li>'
            . '<li>Rundlauf max. 0,02 mm: Messuhr zwischen Spitzen</li><li>Oberfläche Ra 0,8: Rauheitsmessgerät</li></ul>'
            . '<p>Ein Teil außerhalb der Toleranz sperrt das ganze Los. Sperrzettel rot, Meldung an QS.</p>')])]);
    $page->create_instance(['course' => $c3->id, 'section' => 2, 'name' => 'Entwurf Auditplan', 'visible' => 0, 'content' =>
        '<p>Interner Entwurf, nicht veröffentlichen.</p>']);

    // 4. Not enrolled: the connector must not see it.
    $c4 = $gen->create_course(['fullname' => 'Personalgespräche führen', 'shortname' => 'HR-INT', 'category' => $internal->id]);
    $page->create_instance(['course' => $c4->id, 'name' => 'Leitfaden', 'content' => '<p>Nur für Führungskräfte.</p>']);

    foreach ([$c1, $c2, $c3] as $c) {
        $gen->enrol_user($sync->id, $c->id, 'teacher');
        $gen->enrol_user($trainer->id, $c->id, 'editingteacher');
        $gen->enrol_user($anna->id, $c->id, 'student');
        $gen->enrol_user($ben->id, $c->id, 'student');
    }
    echo "Created 4 courses (3 enrolled for kb-sync).\n";
}

echo "URL:   {$CFG->wwwroot}\n";
echo "Token: $token\n";
