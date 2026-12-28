import { Link } from "react-router-dom";

export default function Privacy() {
  return (
    <div className="page-center">
      <article className="prose">
        <Link to="/" className="brand">
          Wisp<span>Share</span>
        </Link>
        <h1>Privacy</h1>
        <p className="subhead">Short version: we don't want your data, and we don't keep it.</p>

        <h2>What we store, and for how long</h2>
        <p>
          A room's text and files are stored only until the room's timer runs out (at most 7 days), or until its creator
          deletes it. Then they're deleted from our database and file storage. There are no accounts, no profiles and
          no backups of room contents.
        </p>

        <h2>End-to-end encrypted rooms</h2>
        <p>
          When you turn on encryption, your browser creates a secret key and puts it in the link after the{" "}
          <span className="mono">#</span>. Browsers never send that part of a link to a server, so the text, files and
          file names are encrypted before they leave your device and our server can't read them. Lose the link and the
          content can't be recovered, by anyone.
        </p>

        <h2>Passwords</h2>
        <p>Room passwords are stored only as salted scrypt hashes, never in plain text.</p>

        <h2>Analytics</h2>
        <p>
          We count things like "a room was created" or "a file was uploaded" so we know whether WispShare is useful. These
          events never include what you typed, file names, file contents or room names. There's no session recording.
          To count unique visitors, the server keeps a one-way hash of your IP address mixed with a secret that changes
          every day, so the same person can't be followed from one day to the next and the IP itself isn't stored.
        </p>

        <h2>Logs</h2>
        <p>
          Our hosting keeps short-lived server logs (about a week) of which API addresses were called and whether they
          worked. Links containing access tokens are cut off before logging.
        </p>

        <h2>Reporting abuse</h2>
        <p>
          Every room has a Report link. Reports go to the person running this WispShare instance, who can remove the
          room.
        </p>

        <p>
          <Link className="btn-secondary" to="/">
            Back to WispShare
          </Link>
        </p>
      </article>
    </div>
  );
}
