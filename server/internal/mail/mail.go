// Package mail sends invitation emails over SMTP. Without SMTP_HOST the sender runs in dev
// mode: nothing leaves the machine and the caller records the skipped delivery instead.
package mail

import (
	"crypto/tls"
	"fmt"
	"net/smtp"
	"strings"
)

// Config carries the SMTP settings from the environment.
type Config struct {
	Host     string
	Port     string
	User     string
	Password string
	From     string
	FromName string
}

// Enabled reports whether real delivery is configured.
func (c Config) Enabled() bool { return c.Host != "" }

// Send delivers one plain-text message. It returns the transport error; callers record the
// outcome in the invitation row.
func headerSafe(s string) string {
	// strip CR/LF so user-controlled names cannot inject SMTP headers
	return strings.Map(func(r rune) rune {
		if r == '\r' || r == '\n' {
			return ' '
		}
		return r
	}, s)
}

func (c Config) Send(to, subject, textBody string) error {
	if !c.Enabled() {
		return nil
	}
	subject = headerSafe(subject)
	to = headerSafe(to)
	from := c.From
	if from == "" {
		from = c.User
	}
	fromName := c.FromName
	if fromName == "" {
		fromName = "Tilework"
	}
	addr := c.Host + ":" + c.Port
	msg := strings.Join([]string{
		"From: " + fromName + " <" + from + ">",
		"To: " + to,
		"Subject: " + subject,
		"MIME-Version: 1.0",
		"Content-Type: text/plain; charset=UTF-8",
		"",
		textBody,
	}, "\r\n")
	if c.Port == "465" {
		// implicit TLS: SMTPS servers expect the handshake before the greeting
		conn, derr := tls.Dial("tcp", addr, &tls.Config{ServerName: c.Host})
		if derr != nil {
			return derr
		}
		defer conn.Close()
		client, cerr := smtp.NewClient(conn, c.Host)
		if cerr != nil {
			return cerr
		}
		defer client.Close()
		if aerr := client.Auth(smtp.PlainAuth("", c.User, c.Password, c.Host)); aerr != nil {
			return aerr
		}
		if aerr := client.Mail(from); aerr != nil {
			return aerr
		}
		if aerr := client.Rcpt(to); aerr != nil {
			return aerr
		}
		w, werr := client.Data()
		if werr != nil {
			return werr
		}
		if _, werr = w.Write([]byte(msg)); werr != nil {
			w.Close()
			return werr
		}
		return w.Close()
	}
	return smtp.SendMail(addr, smtp.PlainAuth("", c.User, c.Password, c.Host), from, []string{to}, []byte(msg))
}

// InvitationText renders the plain-text invitation body.
func InvitationText(kind, orgName, teamName, inviter, role, expires, link string) string {
	var b strings.Builder
	if kind == "team" || kind == "org_team" {
		fmt.Fprintf(&b, "You have been invited to join the team %q of %q as %s.\n\n", teamName, orgName, role)
	} else {
		fmt.Fprintf(&b, "You have been invited to join %q as %s.\n\n", orgName, role)
	}
	if inviter != "" {
		fmt.Fprintf(&b, "Invited by: %s\n", inviter)
	}
	if expires != "" {
		fmt.Fprintf(&b, "Expires: %s\n", expires)
	}
	fmt.Fprintf(&b, "\nOpen this link to accept:\n%s\n\n", link)
	b.WriteString("If you were not expecting this invitation you can safely ignore it.\n")
	return b.String()
}
