import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowDownRight,
  ArrowRight,
  CalendarDays,
  Check,
  ChevronDown,
  CircleHelp,
  Clock3,
  Compass,
  MapPin,
  Menu,
  Search,
  ShieldCheck,
  Sparkles,
  Ticket,
  X,
} from "lucide-react";

const API_URL = import.meta.env.VITE_API_URL || "http://localhost:8000";
const emptyFilters = {
  name: "",
  venue: "",
  category: "",
  min_price: "",
  max_price: "",
  start_date: "",
  end_date: "",
};
const categoryLabels = {
  music: "Music",
  concert: "Music",
  ideas: "Ideas",
  conference: "Ideas",
  sports: "Sports",
  theatre: "Theatre",
  festival: "Festivals",
  festivals: "Festivals",
};
const categoryArtwork = {
  music: "/images/events/music.svg",
  concert: "/images/events/music.svg",
  ideas: "/images/events/ideas.svg",
  conference: "/images/events/ideas.svg",
  sports: "/images/events/sports.svg",
  theatre: "/images/events/theatre.svg",
  festival: "/images/events/festival.svg",
  festivals: "/images/events/festival.svg",
};
const emptyEvent = {
  code: "",
  name: "",
  venue: "",
  category: "music",
  image_url: "",
  starts_at: "",
  ticket_price: "",
  seats_available: "",
};

async function request(path, { token, ...options } = {}) {
  const response = await fetch(`${API_URL}${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...options?.headers,
    },
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    const message = Array.isArray(body.detail)
      ? body.detail.map((error) => error.msg).join(", ")
      : body.detail || "Something went wrong. Please try again.";
    throw new Error(message);
  }
  return response.status === 204 ? null : response.json();
}

function formatDate(value, options = { weekday: "short", month: "short", day: "numeric" }) {
  return new Intl.DateTimeFormat("en", options).format(new Date(value));
}

function formatTime(value) {
  return new Intl.DateTimeFormat("en", { hour: "numeric", minute: "2-digit" }).format(
    new Date(value),
  );
}

function App() {
  const storedSession = useMemo(() => {
    try {
      return JSON.parse(localStorage.getItem("gather-session") || "null");
    } catch {
      return null;
    }
  }, []);
  const [token, setToken] = useState(storedSession?.access_token || "");
  const [user, setUser] = useState(storedSession?.user || null);
  const [events, setEvents] = useState([]);
  const [eventsLoading, setEventsLoading] = useState(true);
  const [eventsError, setEventsError] = useState("");
  const [bookings, setBookings] = useState([]);
  const [activePage, setActivePage] = useState("events");
  const [authMode, setAuthMode] = useState("");
  const [authForm, setAuthForm] = useState({ name: "", email: "", password: "" });
  const [filters, setFilters] = useState(emptyFilters);
  const [ticketCounts, setTicketCounts] = useState({});
  const [eventForm, setEventForm] = useState(emptyEvent);
  const [editingEvent, setEditingEvent] = useState(null);
  const [eventModalOpen, setEventModalOpen] = useState(false);
  const [seatCounts, setSeatCounts] = useState({});
  const [notice, setNotice] = useState(null);
  const [busy, setBusy] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const notify = useCallback((message, type = "success") => {
    setNotice({ message, type });
    window.setTimeout(() => setNotice(null), 4200);
  }, []);

  const loadEvents = useCallback(async (nextFilters = emptyFilters) => {
    const query = new URLSearchParams();
    Object.entries(nextFilters).forEach(([key, value]) => {
      if (value) query.set(key, value);
    });
    const queryString = query.toString();
    setEventsLoading(true);
    setEventsError("");
    try {
      const results = await request(`/api/events${queryString ? `?${queryString}` : ""}`);
      if (!Array.isArray(results)) throw new Error("The events service returned an invalid response.");
      setEvents(results);
    } catch (error) {
      setEvents([]);
      setEventsError(error.message || "Events could not be loaded. Please try again.");
    } finally {
      setEventsLoading(false);
    }
  }, []);

  const loadBookings = useCallback(async (activeToken = token) => {
    if (!activeToken) return;
    try {
      setBookings(await request("/api/bookings/me", { token: activeToken }));
    } catch (error) {
      notify(error.message, "error");
    }
  }, [notify, token]);

  useEffect(() => {
    loadEvents(emptyFilters);
  }, [loadEvents]);

  useEffect(() => {
    if (token) loadBookings(token);
  }, [token, loadBookings]);

  function signOut() {
    localStorage.removeItem("gather-session");
    setToken("");
    setUser(null);
    setBookings([]);
    setActivePage("events");
    notify("You have been signed out.");
  }

  async function submitAuth(event) {
    event.preventDefault();
    setBusy(true);
    try {
      const result = await request(
        `/api/auth/${authMode}`,
        { method: "POST", body: JSON.stringify(authForm) },
      );
      localStorage.setItem("gather-session", JSON.stringify(result));
      setToken(result.access_token);
      setUser(result.user);
      setAuthMode("");
      setAuthForm({ name: "", email: "", password: "" });
      notify(authMode === "register" ? "Welcome to Gather!" : "Welcome back.");
    } catch (error) {
      notify(error.message, "error");
    } finally {
      setBusy(false);
    }
  }

  async function bookEvent(eventItem) {
    if (!token) {
      setAuthMode("login");
      notify("Sign in to reserve your tickets.", "error");
      return;
    }
    setBusy(true);
    try {
      const booking = await request(`/api/events/${eventItem.id}/book`, {
        method: "POST",
        token,
        body: JSON.stringify({ tickets: Number(ticketCounts[eventItem.id] || 1) }),
      });
      const ticketLabel = booking.tickets === 1 ? "ticket" : "tickets";
      notify(
        `You're going to ${booking.event_name}! ${booking.tickets} ${ticketLabel} · $${Number(booking.total_price).toFixed(2)} total.`,
      );
      await Promise.all([loadEvents(filters), loadBookings()]);
    } catch (error) {
      notify(error.message, "error");
    } finally {
      setBusy(false);
    }
  }

  async function cancelBooking(booking) {
    setBusy(true);
    try {
      await request(`/api/bookings/${booking.id}/cancel`, { method: "POST", token });
      notify("Booking cancelled. Your seats have been released.");
      await Promise.all([loadBookings(), loadEvents(filters)]);
    } catch (error) {
      notify(error.message, "error");
    } finally {
      setBusy(false);
    }
  }

  function openEventForm(eventItem = null) {
    setEditingEvent(eventItem);
    setEventModalOpen(true);
    setEventForm(
      eventItem
        ? {
            ...eventItem,
            starts_at: new Date(eventItem.starts_at).toISOString().slice(0, 16),
          }
        : { ...emptyEvent },
    );
  }

  async function saveEvent(event) {
    event.preventDefault();
    setBusy(true);
    const creatingEvent = !editingEvent;
    const payload = {
      ...eventForm,
      image_url: eventForm.image_url || null,
      starts_at: new Date(eventForm.starts_at).toISOString(),
      ticket_price: Number(eventForm.ticket_price),
      seats_available: Number(eventForm.seats_available),
    };
    try {
      await request(
        editingEvent ? `/api/events/${editingEvent.id}` : "/api/events",
        {
          method: editingEvent ? "PUT" : "POST",
          token,
          body: JSON.stringify(payload),
        },
      );
      setEditingEvent(null);
      setEventForm(emptyEvent);
      setEventModalOpen(false);
      notify(editingEvent ? "Event details updated." : "Your event is live.");
      if (creatingEvent) setFilters(emptyFilters);
      await loadEvents(creatingEvent ? emptyFilters : filters);
    } catch (error) {
      notify(error.message, "error");
    } finally {
      setBusy(false);
    }
  }

  async function deleteEvent(eventItem) {
    if (!window.confirm(`Delete "${eventItem.name}"?`)) return;
    try {
      await request(`/api/events/${eventItem.id}`, { method: "DELETE", token });
      notify("Event removed.");
      await loadEvents(filters);
    } catch (error) {
      notify(error.message, "error");
    }
  }

  async function addSeats(eventItem) {
    const seats = Number(seatCounts[eventItem.id]);
    if (!Number.isInteger(seats) || seats < 1) {
      notify("Enter a whole number of seats (at least 1).", "error");
      return;
    }
    try {
      await request(`/api/events/${eventItem.id}/add-seats`, {
        method: "POST",
        token,
        body: JSON.stringify({ seats }),
      });
      setSeatCounts((current) => ({ ...current, [eventItem.id]: "" }));
      notify(`${seats} seats added.`);
      await loadEvents(filters);
    } catch (error) {
      notify(error.message, "error");
    }
  }

  const upcomingBookings = bookings.filter((booking) => booking.status === "confirmed");

  return (
    <div className="app-shell">
      <header className="site-header">
        <a className="brand" href="#" onClick={() => setActivePage("events")} aria-label="Gather home">
          <span className="brand-mark"><Sparkles size={18} fill="currentColor" /></span>
          <span>gather<span className="brand-period">.</span></span>
        </a>
        <button className="mobile-menu" onClick={() => setMobileMenuOpen(!mobileMenuOpen)} aria-label="Toggle menu">
          {mobileMenuOpen ? <X size={21} /> : <Menu size={21} />}
        </button>
        <nav className={`main-nav ${mobileMenuOpen ? "is-open" : ""}`}>
          <button className={activePage === "events" ? "nav-link active" : "nav-link"} onClick={() => { setActivePage("events"); setMobileMenuOpen(false); }}>
            Discover
          </button>
          {user && (
            <button className={activePage === "bookings" ? "nav-link active" : "nav-link"} onClick={() => { setActivePage("bookings"); setMobileMenuOpen(false); }}>
              My tickets
            </button>
          )}
          <a className="nav-link" href="#how-it-works">How it works</a>
        </nav>
        <div className="header-actions">
          {user?.role === "admin" && (
            <button className="button button-outline admin-create" onClick={() => openEventForm()}>
              <span>+</span> Create event
            </button>
          )}
          {user ? (
            <div className="user-menu">
              <span className="user-avatar">{user.name?.slice(0, 1).toUpperCase()}</span>
              <span className="user-name">{user.name}</span>
              <button className="text-button sign-out" onClick={signOut}>Sign out</button>
            </div>
          ) : (
            <>
              <button className="text-button sign-in" onClick={() => setAuthMode("login")}>Sign in</button>
              <button className="button button-dark header-join" onClick={() => setAuthMode("register")}>Join Gather <ArrowRight size={15} /></button>
            </>
          )}
        </div>
      </header>

      <main>
        {activePage === "events" ? (
          <>
            <section className="hero">
              <div className="hero-copy">
                <div className="eyebrow"><span className="eyebrow-dot" /> YOUR CITY, A LITTLE MORE ALIVE</div>
                <h1>Make room<br />for <span>something</span><br /><span className="serif-word">wonderful.</span></h1>
                <p className="hero-subtitle">The best nights don&apos;t happen by accident.<br className="desktop-break" /> Find the people, places and moments worth showing up for.</p>
                <button className="button button-coral hero-cta" onClick={() => document.getElementById("discover")?.scrollIntoView({ behavior: "smooth" })}>
                  Find your next moment <ArrowDownRight size={17} />
                </button>
                <div className="social-proof">
                  <div className="avatar-stack"><span>J</span><span>M</span><span>A</span><span>+</span></div>
                  <span><strong>12k+</strong> people found their crowd</span>
                </div>
              </div>
              <div className="hero-art" aria-label="Illustration of a live event">
                <div className="art-sun" />
                <div className="art-orbit orbit-one" />
                <div className="art-orbit orbit-two" />
                <div className="art-ticket"><Ticket size={21} /><span>LIVE<br />A LITTLE</span></div>
                <div className="art-figure figure-one"><i /><b /><span /></div>
                <div className="art-figure figure-two"><i /><b /><span /></div>
                <div className="art-figure figure-three"><i /><b /><span /></div>
                <div className="art-floor" />
                <div className="art-caption"><span className="caption-line" /> GOOD THINGS HAPPEN OUT THERE</div>
                <div className="art-sticker"><Sparkles size={19} /><span>Make it<br />a night.</span></div>
              </div>
              <div className="hero-index"><span>01</span> / 03</div>
            </section>

            <section className="discovery-section" id="discover">
              <div className="section-heading">
                <div>
                  <div className="eyebrow"><span className="eyebrow-dot" /> THE GOOD STUFF</div>
                  <h2>Find your <span>thing.</span></h2>
                </div>
                <p>Big plans, small rooms, unforgettable stories.<br />Your next favorite night is right here.</p>
              </div>

              <form className="search-panel" onSubmit={(event) => { event.preventDefault(); loadEvents(filters); }}>
                <label className="search-field search-main">
                  <Search size={19} />
                  <span className="sr-only">Search events</span>
                  <input value={filters.name} onChange={(event) => setFilters({ ...filters, name: event.target.value })} placeholder="What are you in the mood for?" />
                </label>
                <label className="search-field">
                  <MapPin size={18} />
                  <span className="sr-only">Venue</span>
                  <input value={filters.venue} onChange={(event) => setFilters({ ...filters, venue: event.target.value })} placeholder="Any location" />
                </label>
                <label className="search-field category-field">
                  <Compass size={18} />
                  <span className="sr-only">Category</span>
                  <select value={filters.category} onChange={(event) => setFilters({ ...filters, category: event.target.value })}>
                    <option value="">All experiences</option>
                    <option value="music">Music</option>
                    <option value="ideas">Ideas</option>
                    <option value="sports">Sports</option>
                    <option value="theatre">Theatre</option>
                    <option value="festival">Festivals</option>
                  </select>
                  <ChevronDown size={14} className="select-chevron" />
                </label>
                <button className="button button-dark search-button" type="submit"><Search size={17} /><span>Explore</span></button>
                <details className="more-filters">
                  <summary>Price &amp; dates <ChevronDown size={14} /></summary>
                  <div className="filter-popover">
                    <label>From $<input aria-label="Minimum price" type="number" min="0" placeholder="0" value={filters.min_price} onChange={(event) => setFilters({ ...filters, min_price: event.target.value })} /></label>
                    <label>To $<input aria-label="Maximum price" type="number" min="0" placeholder="Any" value={filters.max_price} onChange={(event) => setFilters({ ...filters, max_price: event.target.value })} /></label>
                    <label>Starting <input aria-label="Start date" type="date" value={filters.start_date} onChange={(event) => setFilters({ ...filters, start_date: event.target.value })} /></label>
                    <label>Until <input aria-label="End date" type="date" value={filters.end_date} onChange={(event) => setFilters({ ...filters, end_date: event.target.value })} /></label>
                    <button className="button button-dark" type="button" onClick={() => loadEvents(filters)}>Apply filters</button>
                  </div>
                </details>
              </form>

              <div className="event-toolbar">
                <div className="result-count" aria-live="polite">
                  <span>{eventsLoading ? "…" : eventsError ? "—" : events.length.toString().padStart(2, "0")}</span>
                  {" "}{eventsLoading ? "Finding your next plan" : eventsError ? "Events unavailable" : "things to look forward to"}
                </div>
                <div className="sort-note"><Sparkles size={14} /> Thoughtfully picked for you</div>
              </div>

              {eventsLoading ? (
                <div className="event-grid event-grid-loading" role="status" aria-label="Loading events">
                  {Array.from({ length: 3 }, (_, index) => (
                    <div className="event-card event-card-skeleton" key={index}>
                      <div className="skeleton-visual" />
                      <div className="skeleton-content"><span /><span /><span /></div>
                    </div>
                  ))}
                </div>
              ) : eventsError ? (
                <div className="empty-events events-error" role="alert">
                  <span className="empty-icon"><CircleHelp size={25} /></span>
                  <h3>We couldn't load the plans.</h3>
                  <p>{eventsError}</p>
                  <button className="button button-dark" onClick={() => loadEvents(filters)}>Try again <ArrowRight size={15} /></button>
                </div>
              ) : events.length ? (
                <div className="event-grid">
                  {events.map((eventItem, index) => {
                    const started = new Date(eventItem.starts_at) <= new Date();
                    const soldOut = eventItem.seats_available === 0;
                    const imageUrl = eventItem.image_url || categoryArtwork[eventItem.category] || categoryArtwork.festival;
                    return (
                      <article className={`event-card event-color-${index % 4}`} key={eventItem.id}>
                        <div className="event-visual has-image">
                          <img className="event-image" src={imageUrl} alt="" loading="lazy" onError={(event) => { event.currentTarget.hidden = true; }} />
                          <div className="visual-shape shape-back" />
                          <div className="visual-shape shape-front" />
                          <span className="event-category">{categoryLabels[eventItem.category] || eventItem.category}</span>
                          <div className="visual-title">{eventItem.name.split(" ").slice(0, 2).join(" ")}</div>
                          <span className="visual-number">{String(index + 1).padStart(2, "0")}</span>
                          <div className="event-date-badge"><strong>{formatDate(eventItem.starts_at, { month: "short", day: "2-digit" }).split(" ")[1]}</strong><span>{formatDate(eventItem.starts_at, { month: "short" }).toUpperCase()}</span></div>
                          <span className="visual-spark">✳</span>
                        </div>
                        <div className="event-content">
                          <div className="event-details">
                            <span><CalendarDays size={14} /> {formatDate(eventItem.starts_at)}</span>
                            <span><Clock3 size={14} /> {formatTime(eventItem.starts_at)}</span>
                          </div>
                          <h3>{eventItem.name}</h3>
                          <p className="event-venue"><MapPin size={15} /> {eventItem.venue}</p>
                          <div className="event-card-footer">
                            <div><strong className="event-price">${Number(eventItem.ticket_price).toFixed(2)}</strong><span className="price-label"> / ticket</span><span className={`seats-label ${soldOut ? "sold-out" : ""}`}>{soldOut ? "Sold out" : `${eventItem.seats_available} left`}</span></div>
                            {user?.role === "admin" ? (
                              <div className="admin-actions">
                                <button className="icon-action" title="Edit event" onClick={() => openEventForm(eventItem)}>Edit</button>
                                <button className="icon-action danger" title="Delete event" onClick={() => deleteEvent(eventItem)}>Delete</button>
                                <input aria-label={`Seats to add to ${eventItem.name}`} type="number" min="1" placeholder="+ seats" value={seatCounts[eventItem.id] || ""} onChange={(event) => setSeatCounts({ ...seatCounts, [eventItem.id]: event.target.value })} />
                                <button className="icon-action" onClick={() => addSeats(eventItem)}>Add</button>
                              </div>
                            ) : (
                              <div className="book-actions">
                                <select aria-label={`Number of tickets for ${eventItem.name}`} disabled={soldOut || started} value={ticketCounts[eventItem.id] || "1"} onChange={(event) => setTicketCounts({ ...ticketCounts, [eventItem.id]: event.target.value })}>
                                  {Array.from({ length: Math.min(eventItem.seats_available, 8) }, (_, ticketIndex) => ticketIndex + 1).map((count) => <option key={count} value={count}>{count}</option>)}
                                </select>
                                <button className="button button-dark book-button" disabled={soldOut || started || busy} onClick={() => bookEvent(eventItem)}>{soldOut ? "Sold out" : started ? "Started" : "Book"} <ArrowRight size={15} /></button>
                              </div>
                            )}
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              ) : (
                <div className="empty-events">
                  <span className="empty-icon"><Ticket size={25} /></span>
                  <h3>No plans match just yet.</h3>
                  <p>Try a different search, or check back soon for something good.</p>
                  <button className="text-button" onClick={() => { setFilters(emptyFilters); loadEvents(emptyFilters); }}>Clear all filters <ArrowRight size={15} /></button>
                </div>
              )}
              {!eventsLoading && !eventsError && events.length > 0 && <button className="button button-outline browse-more" onClick={() => loadEvents(filters)}>Refresh events <ArrowRight size={15} /></button>}
            </section>

            <section className="promise-band" id="how-it-works">
              <div className="promise-icon"><ShieldCheck size={23} /></div>
              <div><span className="eyebrow">YOUR NIGHT, WITHOUT THE WORRY</span><h2>Good plans. <span>No guesswork.</span></h2></div>
              <p>Clear prices, instant confirmation, and easy cancellations before the show. We make the getting-there part simple.</p>
              <div className="promise-stats"><strong>100%</strong><span>good energy</span></div>
            </section>
          </>
        ) : (
          <section className="bookings-page">
            <div className="eyebrow"><span className="eyebrow-dot" /> YOUR PLANS</div>
            <h1>Your next <span>good night.</span></h1>
            <p className="bookings-intro">All your tickets, together in one happy place.</p>
            {bookings.length ? (
              <div className="booking-list">
                {bookings.map((booking) => {
                  const canCancel = booking.status === "confirmed" && new Date(booking.starts_at) > new Date();
                  return (
                    <article className="booking-item" key={booking.id}>
                      <div className="booking-date"><strong>{formatDate(booking.starts_at, { day: "2-digit" }).toUpperCase()}</strong><span>{formatDate(booking.starts_at, { month: "short" }).toUpperCase()}</span></div>
                      <div className="booking-info"><span className="event-category-label">{booking.event_code}</span><h2>{booking.event_name}</h2><p><CalendarDays size={14} /> {formatDate(booking.starts_at, { weekday: "long", month: "long", day: "numeric", year: "numeric" })} · {formatTime(booking.starts_at)}</p><p><MapPin size={14} /> {booking.venue}</p></div>
                      <div className="booking-total"><span>{booking.tickets} {booking.tickets === 1 ? "ticket" : "tickets"}</span><strong>${Number(booking.total_price).toFixed(2)}</strong><span className={`booking-status ${booking.status}`}>{booking.status}</span></div>
                      {canCancel && <button className="button button-outline cancel-button" disabled={busy} onClick={() => cancelBooking(booking)}>Cancel booking</button>}
                    </article>
                  );
                })}
              </div>
            ) : (
              <div className="empty-events booking-empty"><span className="empty-icon"><Ticket size={25} /></span><h3>No tickets just yet.</h3><p>Your next favorite memory is waiting to be made.</p><button className="button button-dark" onClick={() => setActivePage("events")}>Explore events <ArrowRight size={15} /></button></div>
            )}
          </section>
        )}
      </main>

      <footer className="site-footer">
        <a className="brand footer-brand" href="#" onClick={() => setActivePage("events")}><span className="brand-mark"><Sparkles size={16} fill="currentColor" /></span><span>gather<span className="brand-period">.</span></span></a>
        <span>Made for getting out there. © {new Date().getFullYear()} Gather</span>
        <a href="mailto:hello@gather.example"><CircleHelp size={15} /> Need a hand?</a>
      </footer>

      {notice && <div className={`toast ${notice.type}`} role="status"><span>{notice.type === "success" ? <Check size={16} /> : <X size={16} />}</span>{notice.message}<button aria-label="Dismiss notification" onClick={() => setNotice(null)}><X size={15} /></button></div>}

      {authMode && (
        <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setAuthMode(""); }}>
          <section className="modal auth-modal" aria-labelledby="auth-title" role="dialog" aria-modal="true">
            <button className="modal-close" aria-label="Close" onClick={() => setAuthMode("")}><X size={20} /></button>
            <span className="modal-icon"><Sparkles size={20} fill="currentColor" /></span>
            <div className="eyebrow">{authMode === "register" ? "LET'S MAKE SOME PLANS" : "GOOD TO SEE YOU AGAIN"}</div>
            <h2 id="auth-title">{authMode === "register" ? "Come on in." : "Welcome back."}</h2>
            <p>{authMode === "register" ? "Create your account and find your people." : "Sign in and pick up where you left off."}</p>
            <form className="stacked-form" onSubmit={submitAuth}>
              {authMode === "register" && <label>Your name<input autoComplete="name" required maxLength="100" value={authForm.name} onChange={(event) => setAuthForm({ ...authForm, name: event.target.value })} placeholder="Jamie Parker" /></label>}
              <label>Email address<input type="email" autoComplete="email" required value={authForm.email} onChange={(event) => setAuthForm({ ...authForm, email: event.target.value })} placeholder="you@example.com" /></label>
              <label>Password<input type="password" autoComplete={authMode === "register" ? "new-password" : "current-password"} minLength={authMode === "register" ? 10 : 1} required value={authForm.password} onChange={(event) => setAuthForm({ ...authForm, password: event.target.value })} placeholder={authMode === "register" ? "At least 10 characters" : "Your password"} /></label>
              <button className="button button-dark modal-submit" disabled={busy}>{busy ? "One moment..." : authMode === "register" ? "Create my account" : "Sign in"} <ArrowRight size={16} /></button>
            </form>
            <div className="modal-switch">{authMode === "register" ? "Already part of the crowd?" : "New around here?"} <button className="text-button" onClick={() => setAuthMode(authMode === "register" ? "login" : "register")}>{authMode === "register" ? "Sign in" : "Create account"}</button></div>
          </section>
        </div>
      )}

      {user?.role === "admin" && eventModalOpen && (
        <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) { setEditingEvent(null); setEventForm(emptyEvent); setEventModalOpen(false); } }}>
          <section className="modal event-modal" aria-labelledby="event-modal-title" role="dialog" aria-modal="true">
            <button className="modal-close" aria-label="Close" onClick={() => { setEditingEvent(null); setEventForm(emptyEvent); setEventModalOpen(false); }}><X size={20} /></button>
            <div className="eyebrow"><span className="eyebrow-dot" /> ADMIN STUDIO</div>
            <h2 id="event-modal-title">{editingEvent ? "Edit the details." : "Make it an occasion."}</h2>
            <form className="stacked-form" onSubmit={saveEvent}>
              <label>Event name<input required minLength="2" maxLength="160" value={eventForm.name} onChange={(event) => setEventForm({ ...eventForm, name: event.target.value })} placeholder="Something wonderful" /></label>
              <div className="form-two-col"><label>Event code<input required minLength="2" maxLength="40" value={eventForm.code} onChange={(event) => setEventForm({ ...eventForm, code: event.target.value })} placeholder="EVT-2026-01" /></label><label>Category<select value={eventForm.category} onChange={(event) => setEventForm({ ...eventForm, category: event.target.value })}><option value="music">Music</option><option value="ideas">Ideas</option><option value="sports">Sports</option><option value="theatre">Theatre</option><option value="festival">Festivals</option></select></label></div>
              <label>Venue<input required minLength="2" maxLength="160" value={eventForm.venue} onChange={(event) => setEventForm({ ...eventForm, venue: event.target.value })} placeholder="The Grand Hall" /></label>
              <label>Image URL<input maxLength="2048" value={eventForm.image_url || ""} onChange={(event) => setEventForm({ ...eventForm, image_url: event.target.value })} placeholder="/images/events/music.svg" /></label>
              <div className="form-two-col"><label>Date &amp; time<input type="datetime-local" required value={eventForm.starts_at} onChange={(event) => setEventForm({ ...eventForm, starts_at: event.target.value })} /></label><label>Ticket price ($)<input type="number" min="0" step="0.01" required value={eventForm.ticket_price} onChange={(event) => setEventForm({ ...eventForm, ticket_price: event.target.value })} placeholder="24.00" /></label></div>
              <label>Seats available<input type="number" min="0" step="1" required value={eventForm.seats_available} onChange={(event) => setEventForm({ ...eventForm, seats_available: event.target.value })} placeholder="100" /></label>
              <button className="button button-dark modal-submit" disabled={busy}>{editingEvent ? "Save changes" : "Publish event"} <ArrowRight size={16} /></button>
            </form>
          </section>
        </div>
      )}
    </div>
  );
}

export default App;
