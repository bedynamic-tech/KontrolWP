<?php
/**
 * The files and codes search engines and AI tools look for (0.20.0): site
 * verification tags, a robots.txt editor, llms.txt, and IndexNow.
 *
 * Nothing is written to disk. robots.txt, llms.txt and the IndexNow key file
 * are answered by WordPress itself, so removing the plugin removes them. When
 * another SEO plugin is active this class does nothing, so two plugins never
 * answer for the same file.
 *
 * @package KontrolWP_Connect
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

class KontrolWP_Connect_SEO_Tools {

	/** Small settings, read on every request. */
	const OPTION = 'kontrolwp_connect_seo_tools';
	/** The two texts, read only when their file is asked for. */
	const TEXTS_OPTION = 'kontrolwp_connect_seo_tools_texts';

	/** The latest IndexNow submissions, newest first. Not autoloaded. */
	const INDEXNOW_LOG = 'kontrolwp_connect_indexnow_log';

	const INDEXNOW_LOG_SIZE = 20;
	/** Addresses one request from the dashboard may name. */
	const INDEXNOW_MAX_URLS = 100;
	/** Pages sent when the whole site is submitted; IndexNow itself takes 10,000 at a time. */
	const INDEXNOW_MAX_ALL = 5000;

	const MAX_ROBOTS = 5000;
	const MAX_LLMS   = 20000;

	/** Verification tags: setting key => meta name. */
	const VERIFY = array(
		'google'    => 'google-site-verification',
		'bing'      => 'msvalidate.01',
		'yandex'    => 'yandex-verification',
		'baidu'     => 'baidu-site-verification',
		'pinterest' => 'p:domain_verify',
	);

	const DEFAULTS = array(
		'verify'      => array(
			'google'    => '',
			'bing'      => '',
			'yandex'    => '',
			'baidu'     => '',
			'pinterest' => '',
		),
		'robots_mode' => 'default',
		'llms_mode'   => 'off',
		'indexnow'    => false,
		'indexnow_key' => '',
	);

	public static function register_routes( $auth ) {
		$ns = KontrolWP_Connect_Rest::NAMESPACE_V1;
		foreach ( array(
			'/seo/tools'      => 'report_route',
			'/seo/tools/save' => 'save_route',
			'/seo/tools/remove-robots-file' => 'remove_robots_file_route',
			'/seo/indexnow'        => 'indexnow_route',
			'/seo/indexnow/submit' => 'indexnow_submit_route',
		) as $path => $method ) {
			register_rest_route(
				$ns,
				$path,
				array(
					'methods'             => 'POST',
					'callback'            => array( __CLASS__, $method ),
					'permission_callback' => $auth,
				)
			);
		}
	}

	/* ---- Pure helpers (tested outside WordPress) ---- */

	/** A verification code from what was pasted: the code itself, or a whole meta tag it sits in. */
	public static function clean_code( $value ) {
		$value = trim( (string) $value );
		if ( preg_match( '/content\s*=\s*["\']([^"\']+)["\']/i', $value, $m ) ) {
			$value = $m[1];
		}
		return preg_match( '/^[A-Za-z0-9_\-.=]{1,200}$/', $value ) ? $value : '';
	}

	/** Settings from untrusted input: only known keys of the right shape. */
	public static function clean( $input ) {
		$out = self::DEFAULTS;
		if ( isset( $input['verify'] ) && is_array( $input['verify'] ) ) {
			foreach ( array_keys( self::VERIFY ) as $key ) {
				if ( isset( $input['verify'][ $key ] ) ) {
					$out['verify'][ $key ] = self::clean_code( $input['verify'][ $key ] );
				}
			}
		}
		if ( isset( $input['robots_mode'] ) && in_array( $input['robots_mode'], array( 'default', 'custom' ), true ) ) {
			$out['robots_mode'] = $input['robots_mode'];
		}
		if ( isset( $input['llms_mode'] ) && in_array( $input['llms_mode'], array( 'off', 'auto', 'custom' ), true ) ) {
			$out['llms_mode'] = $input['llms_mode'];
		}
		$out['indexnow'] = ! empty( $input['indexnow'] );
		if ( isset( $input['indexnow_key'] ) && is_string( $input['indexnow_key'] ) && preg_match( '/^[A-Za-z0-9]{16,64}$/', $input['indexnow_key'] ) ) {
			$out['indexnow_key'] = $input['indexnow_key'];
		}
		return $out;
	}

	/**
	 * Whether robots.txt text is acceptable. Returns an error message, or an
	 * empty string. Only robots directives and comments are allowed, and a rule
	 * that asks every crawler to skip the whole site is refused, since a stray
	 * line there removes a site from search.
	 */
	public static function robots_error( $text ) {
		$text = (string) $text;
		if ( strlen( $text ) > self::MAX_ROBOTS ) {
			return 'robots.txt can be up to ' . self::MAX_ROBOTS . ' characters.';
		}
		$agents  = array();
		$in_rule = false;
		foreach ( preg_split( '/\r\n|\r|\n/', $text ) as $number => $line ) {
			$line = trim( $line );
			if ( '' === $line || '#' === $line[0] ) {
				continue;
			}
			if ( ! preg_match( '/^(user-agent|allow|disallow|sitemap|crawl-delay|host)\s*:\s*(.*)$/i', $line, $m ) || preg_match( '/[\x00-\x08\x0B\x0C\x0E-\x1F]/', $line ) ) {
				return 'Line ' . ( $number + 1 ) . ' is not a robots.txt rule.';
			}
			$field = strtolower( $m[1] );
			$value = trim( $m[2] );
			if ( 'user-agent' === $field ) {
				if ( $in_rule ) {
					$agents  = array();
					$in_rule = false;
				}
				$agents[] = strtolower( $value );
			} elseif ( 'disallow' === $field ) {
				$in_rule = true;
				if ( '/' === $value && in_array( '*', $agents, true ) ) {
					return 'That would ask every search engine to skip the whole site.';
				}
			} elseif ( 'allow' === $field || 'crawl-delay' === $field ) {
				$in_rule = true;
			}
		}
		return '';
	}

	/** What /robots.txt should say. A site that discourages search engines keeps WordPress's own answer. */
	public static function robots_output( $mode, $custom, $default, $public, $sitemap = '' ) {
		if ( 'custom' !== $mode || ! $public || '' === trim( (string) $custom ) ) {
			return $default;
		}
		$out = rtrim( str_replace( array( "\r\n", "\r" ), "\n", (string) $custom ) ) . "\n";
		// WordPress adds its sitemap to its own robots.txt; custom text replaces that, so it is added back unless the text names one.
		if ( '' !== $sitemap && ! preg_match( '/^\s*sitemap\s*:/im', $out ) ) {
			$out .= "\nSitemap: " . $sitemap . "\n";
		}
		return $out;
	}

	/**
	 * The llms.txt text made from the site's identity and its pages.
	 * $pages and $posts are lists of array( title, url, excerpt ).
	 */
	public static function llms_auto( $site_name, $tagline, $pages, $posts ) {
		$out = '# ' . trim( preg_replace( '/\s+/', ' ', $site_name ) ) . "\n";
		if ( '' !== trim( $tagline ) ) {
			$out .= '> ' . trim( preg_replace( '/\s+/', ' ', $tagline ) ) . "\n";
		}
		$list = function ( $heading, $items ) {
			if ( ! $items ) {
				return '';
			}
			$text = "\n## " . $heading . "\n";
			foreach ( $items as $item ) {
				$title    = trim( preg_replace( '/[\[\]\s]+/', ' ', $item[0] ) );
				$excerpt  = trim( preg_replace( '/\s+/', ' ', $item[2] ) );
				$excerpt  = function_exists( 'mb_substr' ) ? mb_substr( $excerpt, 0, 120 ) : substr( $excerpt, 0, 120 );
				$text    .= '- [' . $title . '](' . $item[1] . ')' . ( '' !== $excerpt ? ': ' . $excerpt : '' ) . "\n";
			}
			return $text;
		};
		return $out . $list( 'Pages', $pages ) . $list( 'Recent posts', $posts );
	}

	/** The JSON an IndexNow submission carries. */
	public static function indexnow_payload( $host, $key, $key_url, $urls ) {
		return array(
			'host'        => $host,
			'key'         => $key,
			'keyLocation' => $key_url,
			'urlList'     => array_values( array_unique( $urls ) ),
		);
	}

	/**
	 * The full address of a page on this site from what was typed: a whole
	 * address or a path like /about. Empty when it is not on this site, since
	 * IndexNow refuses a batch that names another host.
	 */
	public static function indexnow_url( $value, $home ) {
		$value = trim( (string) $value );
		$site  = parse_url( $home ); // phpcs:ignore WordPress.WP.AlternativeFunctions.parse_url_parse_url
		if ( '' === $value || strlen( $value ) > 2000 || preg_match( '/[\s\x00-\x1F\x7F<>"\\\\]/', $value ) || empty( $site['host'] ) ) {
			return '';
		}
		$origin = $site['scheme'] . '://' . $site['host'] . ( isset( $site['port'] ) ? ':' . $site['port'] : '' );
		if ( '/' === $value[0] ) {
			if ( 0 === strpos( $value, '//' ) ) {
				return '';
			}
			$value = $origin . $value;
		}
		$url = parse_url( $value ); // phpcs:ignore WordPress.WP.AlternativeFunctions.parse_url_parse_url
		if ( ! is_array( $url ) || empty( $url['scheme'] ) || empty( $url['host'] ) || isset( $url['user'] ) || ! in_array( strtolower( $url['scheme'] ), array( 'http', 'https' ), true ) ) {
			return '';
		}
		if ( strtolower( $url['host'] ) !== strtolower( $site['host'] ) || ( isset( $url['port'] ) ? $url['port'] : 0 ) !== ( isset( $site['port'] ) ? $site['port'] : 0 ) ) {
			return '';
		}
		// A site in a folder can only speak for addresses inside that folder.
		$base = isset( $site['path'] ) ? rtrim( $site['path'], '/' ) : '';
		$path = isset( $url['path'] ) ? $url['path'] : '/';
		if ( '' !== $base && $path !== $base && 0 !== strpos( $path, $base . '/' ) ) {
			return '';
		}
		return (string) preg_replace( '/#.*$/', '', $value );
	}

	/** The submissions list with a new one at the front, cut to size. */
	public static function indexnow_log_add( $log, $entry ) {
		array_unshift( $log, $entry );
		return array_slice( $log, 0, self::INDEXNOW_LOG_SIZE );
	}

	/* ---- Storage ---- */

	public static function settings() {
		$saved = get_option( self::OPTION, array() );
		return self::clean( is_array( $saved ) ? $saved : array() );
	}

	/**
	 * Fill verification codes and a custom robots.txt from another SEO plugin.
	 * A code is set only where there is none; robots.txt only while KontrolWP
	 * still uses WordPress's default and has no text of its own, and only when
	 * the text passes the same check as one typed here. Returns the names of
	 * what changed ("verify.google", "robots_text").
	 */
	public static function import( $found ) {
		$settings = self::settings();
		$texts    = self::texts();
		$changed  = array();
		foreach ( array_keys( self::VERIFY ) as $service ) {
			$code = isset( $found[ 'verify.' . $service ] ) ? self::clean_code( $found[ 'verify.' . $service ] ) : '';
			if ( '' !== $code && '' === $settings['verify'][ $service ] ) {
				$settings['verify'][ $service ] = $code;
				$changed[]                      = 'verify.' . $service;
			}
		}
		$robots = isset( $found['robots_text'] ) && is_string( $found['robots_text'] ) ? $found['robots_text'] : '';
		if ( '' !== trim( $robots ) && 'default' === $settings['robots_mode'] && '' === trim( $texts['robots'] ) && '' === self::robots_error( $robots ) ) {
			$settings['robots_mode'] = 'custom';
			$texts['robots']         = str_replace( array( "\r\n", "\r" ), "\n", $robots );
			$changed[]               = 'robots_text';
		}
		if ( $changed ) {
			update_option( self::OPTION, self::clean( $settings ), true );
			update_option( self::TEXTS_OPTION, $texts, false );
		}
		return $changed;
	}

	private static function texts() {
		$saved = get_option( self::TEXTS_OPTION, array() );
		$saved = is_array( $saved ) ? $saved : array();
		return array(
			'robots' => isset( $saved['robots'] ) ? (string) $saved['robots'] : '',
			'llms'   => isset( $saved['llms'] ) ? (string) $saved['llms'] : '',
		);
	}

	/* ---- Front end ---- */

	public static function boot() {
		// Like the rest of SEO Management, nothing here runs while it is switched off. The saved settings are kept.
		$seo = KontrolWP_Connect_SEO::settings();
		if ( empty( $seo['enabled'] ) || '' !== KontrolWP_Connect_SEO::conflict() ) {
			return;
		}
		$settings = self::settings();
		if ( array_filter( $settings['verify'] ) ) {
			add_action( 'wp_head', array( __CLASS__, 'print_verification' ), 2 );
		}
		if ( 'custom' === $settings['robots_mode'] ) {
			add_filter( 'robots_txt', array( __CLASS__, 'filter_robots_txt' ), 20, 2 );
		}
		if ( 'off' !== $settings['llms_mode'] || ( $settings['indexnow'] && '' !== $settings['indexnow_key'] ) ) {
			add_action( 'parse_request', array( __CLASS__, 'serve_files' ) );
			// A second chance before WordPress's own redirects, for requests that reach a template without passing parse_request first.
			add_action( 'template_redirect', array( __CLASS__, 'serve_files' ), 0 );
		}
		if ( $settings['indexnow'] && '' !== $settings['indexnow_key'] ) {
			add_action( 'wp_trash_post', array( __CLASS__, 'indexnow_remember' ) );
			add_action( 'pre_post_update', array( __CLASS__, 'indexnow_remember' ) );
			add_action( 'transition_post_status', array( __CLASS__, 'indexnow_post' ), 20, 3 );
			add_action( 'before_delete_post', array( __CLASS__, 'indexnow_deleted' ) );
		}
	}

	/** Verification tags go on the home page, where search engines look for them. */
	public static function print_verification() {
		if ( ! is_front_page() && ! is_home() ) {
			return;
		}
		$settings = self::settings();
		$tags     = array();
		foreach ( self::VERIFY as $key => $name ) {
			if ( '' !== $settings['verify'][ $key ] ) {
				$tags[] = '<meta name="' . esc_attr( $name ) . '" content="' . esc_attr( $settings['verify'][ $key ] ) . '" />';
			}
		}
		if ( $tags ) {
			echo implode( "\n", $tags ) . "\n"; // phpcs:ignore WordPress.Security.EscapeOutput
		}
	}

	public static function filter_robots_txt( $output, $public ) {
		$texts = self::texts();
		$sitemap = function_exists( 'wp_sitemaps_get_server' ) && wp_sitemaps_get_server()->sitemaps_enabled() ? esc_url( get_sitemap_url( 'index' ) ) : '';
		return self::robots_output( 'custom', $texts['robots'], $output, (bool) $public, $sitemap );
	}

	/** The request's path with the site's own folder taken off. */
	private static function request_path() {
		$uri  = isset( $_SERVER['REQUEST_URI'] ) ? wp_unslash( $_SERVER['REQUEST_URI'] ) : '/'; // phpcs:ignore WordPress.Security
		$path = '/' . ltrim( (string) wp_parse_url( $uri, PHP_URL_PATH ), '/' );
		$base = wp_parse_url( home_url(), PHP_URL_PATH );
		$base = is_string( $base ) ? rtrim( $base, '/' ) : '';
		if ( '' !== $base && 0 === strpos( $path, $base . '/' ) ) {
			$path = substr( $path, strlen( $base ) );
		}
		return $path;
	}

	/** Answer /llms.txt and the IndexNow key file. */
	public static function serve_files() {
		$settings = self::settings();
		$path     = self::request_path();
		$body     = null;
		if ( '/llms.txt' === $path && 'off' !== $settings['llms_mode'] ) {
			$texts = self::texts();
			$body  = 'custom' === $settings['llms_mode'] && '' !== trim( $texts['llms'] ) ? $texts['llms'] : self::llms_text();
		} elseif ( $settings['indexnow'] && '' !== $settings['indexnow_key'] && '/' . $settings['indexnow_key'] . '.txt' === $path ) {
			$body = $settings['indexnow_key'];
		}
		if ( null === $body ) {
			return;
		}
		status_header( 200 );
		header( 'Content-Type: text/plain; charset=utf-8' );
		header( 'X-Robots-Tag: noindex' );
		echo $body; // phpcs:ignore WordPress.Security.EscapeOutput
		exit;
	}

	/** The generated llms.txt, kept for an hour so a crawler's visits cost nothing. */
	private static function llms_text() {
		$cached = get_transient( 'kontrolwp_connect_llms' );
		if ( is_string( $cached ) ) {
			return $cached;
		}
		$text = self::llms_auto(
			html_entity_decode( get_bloginfo( 'name' ), ENT_QUOTES, 'UTF-8' ),
			KontrolWP_Connect_SEO::usable_tagline( html_entity_decode( get_bloginfo( 'description' ), ENT_QUOTES, 'UTF-8' ) ),
			self::listing( 'page', 20, 'menu_order title', 'ASC' ),
			self::listing( 'post', 20, 'date', 'DESC' )
		);
		set_transient( 'kontrolwp_connect_llms', $text, HOUR_IN_SECONDS );
		return $text;
	}

	/** Published content of one type that is not marked hidden, as array( title, url, excerpt ). */
	private static function listing( $type, $count, $orderby, $order ) {
		$seo = KontrolWP_Connect_SEO::settings();
		if ( in_array( $type, $seo['hidden_types'], true ) ) {
			return array();
		}
		$posts = get_posts(
			array(
				'post_type'        => $type,
				'post_status'      => 'publish',
				'posts_per_page'   => $count,
				'orderby'          => $orderby,
				'order'            => $order,
				'suppress_filters' => true,
				'has_password'     => false,
				'meta_query'       => array(
					'relation' => 'OR',
					array(
						'key'     => KontrolWP_Connect_SEO::META_NOINDEX,
						'compare' => 'NOT EXISTS',
					),
					array(
						'key'     => KontrolWP_Connect_SEO::META_NOINDEX,
						'value'   => '1',
						'compare' => '!=',
					),
				),
			)
		);
		$out = array();
		foreach ( $posts as $post ) {
			$excerpt = '' !== trim( (string) $post->post_excerpt ) ? $post->post_excerpt : '';
			$out[]   = array(
				html_entity_decode( get_the_title( $post ), ENT_QUOTES, 'UTF-8' ),
				(string) get_permalink( $post ),
				wp_strip_all_tags( $excerpt ),
			);
		}
		return $out;
	}

	/** Addresses published content had before this request changed it: post ID => address. */
	private static $indexnow_links = array();

	/**
	 * Keep a published post's address before it changes. Once it is a draft or
	 * in the trash WordPress gives another address, which no search engine has.
	 */
	public static function indexnow_remember( $post_id ) {
		$post = get_post( $post_id );
		// Trashing renames the slug before pre_post_update; the address was kept on wp_trash_post.
		if ( ! $post || 'publish' !== $post->post_status || '__trashed' === substr( $post->post_name, -9 ) ) {
			return;
		}
		self::$indexnow_links[ $post->ID ] = (string) get_permalink( $post );
	}

	/** Whether search engines may hear about this content at all. */
	private static function indexnow_allows( $post ) {
		if ( ! ( $post instanceof WP_Post ) || 'attachment' === $post->post_type || ! is_post_type_viewable( $post->post_type ) || '0' === (string) get_option( 'blog_public', '1' ) ) {
			return false;
		}
		$seo = KontrolWP_Connect_SEO::settings();
		return ! in_array( $post->post_type, $seo['hidden_types'], true );
	}

	/** Tell search engines that join IndexNow when published content appears, changes, moves or is removed. */
	public static function indexnow_post( $new_status, $old_status, $post ) {
		$published = 'publish' === $new_status;
		if ( ( ! $published && 'publish' !== $old_status ) || ! self::indexnow_allows( $post ) ) {
			return;
		}
		if ( $published && get_post_meta( $post->ID, KontrolWP_Connect_SEO::META_NOINDEX, true ) ) {
			return;
		}
		$before = isset( self::$indexnow_links[ $post->ID ] ) ? self::$indexnow_links[ $post->ID ] : '';
		$now    = (string) get_permalink( $post );
		// A changed address is sent with the old one, so the old one is dropped sooner.
		$urls = $published ? array( $now, $before ) : array( '' !== $before ? $before : $now );
		self::indexnow_notify( $post->ID, array_values( array_unique( array_filter( $urls ) ) ), $published );
	}

	/** Published content deleted for good without going through the trash. */
	public static function indexnow_deleted( $post_id ) {
		$post = get_post( $post_id );
		if ( $post && 'publish' === $post->post_status && self::indexnow_allows( $post ) ) {
			self::indexnow_notify( $post->ID, array_filter( array( (string) get_permalink( $post ) ) ), false );
		}
	}

	/** Send one post's addresses without making the editor wait, at most once a minute for the same change. */
	private static function indexnow_notify( $post_id, $urls, $published ) {
		$recent = 'kontrolwp_connect_indexnow_' . $post_id . ( $published ? '' : '_removed' );
		if ( ! $urls || ( 1 === count( $urls ) && get_transient( $recent ) ) ) {
			return;
		}
		set_transient( $recent, 1, MINUTE_IN_SECONDS );
		self::indexnow_send( $urls, false );
	}

	/**
	 * Submit addresses to IndexNow and note it in the log. A blocking send
	 * records the HTTP status (0 when IndexNow could not be reached); otherwise
	 * the answer is not known and the status is null.
	 */
	private static function indexnow_send( $urls, $blocking ) {
		$settings = self::settings();
		$response = wp_remote_post(
			'https://api.indexnow.org/indexnow',
			array(
				'blocking' => $blocking,
				'timeout'  => $blocking ? 15 : 3,
				'headers'  => array( 'Content-Type' => 'application/json; charset=utf-8' ),
				'body'     => wp_json_encode( self::indexnow_payload( wp_parse_url( home_url(), PHP_URL_HOST ), $settings['indexnow_key'], home_url( '/' . $settings['indexnow_key'] . '.txt' ), $urls ) ),
			)
		);
		$entry = array(
			'at'     => time(),
			'auto'   => ! $blocking,
			'count'  => count( $urls ),
			'url'    => (string) reset( $urls ),
			'status' => $blocking ? ( is_wp_error( $response ) ? 0 : (int) wp_remote_retrieve_response_code( $response ) ) : null,
		);
		update_option( self::INDEXNOW_LOG, self::indexnow_log_add( self::indexnow_log(), $entry ), false );
		return $entry;
	}

	private static function indexnow_log() {
		$log = get_option( self::INDEXNOW_LOG, array() );
		return is_array( $log ) ? $log : array();
	}

	/** Every published page search engines may list, newest change first, with the home page in front. */
	private static function indexnow_all_urls() {
		$seo   = KontrolWP_Connect_SEO::settings();
		$types = array_diff( array_filter( get_post_types( array( 'public' => true ) ), 'is_post_type_viewable' ), array( 'attachment' ), $seo['hidden_types'] );
		$urls  = array( home_url( '/' ) );
		for ( $page = 1; $types && count( $urls ) < self::INDEXNOW_MAX_ALL; $page++ ) {
			$posts = get_posts(
				KontrolWP_Connect_SEO::sitemap_posts_query(
					array(
						'post_type'        => array_values( $types ),
						'post_status'      => 'publish',
						'posts_per_page'   => 500,
						'paged'            => $page,
						'orderby'          => array(
							'modified' => 'DESC',
							'ID'       => 'DESC',
						),
						'has_password'     => false,
						'suppress_filters' => true,
					)
				)
			);
			foreach ( $posts as $post ) {
				$urls[] = (string) get_permalink( $post );
			}
			if ( count( $posts ) < 500 ) {
				break;
			}
		}
		return array_slice( array_values( array_unique( array_filter( $urls ) ) ), 0, self::INDEXNOW_MAX_ALL );
	}

	/* ---- Dashboard routes ---- */

	public static function report() {
		$settings = self::settings();
		$texts    = self::texts();
		$default  = '';
		if ( function_exists( 'do_robots' ) ) {
			// WordPress's own answer, without the custom text.
			remove_filter( 'robots_txt', array( __CLASS__, 'filter_robots_txt' ), 20 );
			$public  = '0' !== (string) get_option( 'blog_public', '1' );
			$default = (string) apply_filters( 'robots_txt', self::core_robots( $public ), $public ); // phpcs:ignore WordPress.NamingConventions.PrefixAllGlobals
			if ( 'custom' === $settings['robots_mode'] ) {
				add_filter( 'robots_txt', array( __CLASS__, 'filter_robots_txt' ), 20, 2 );
			}
		}
		return array(
			'settings'          => array(
				'verify'      => $settings['verify'],
				'robots_mode' => $settings['robots_mode'],
				'robots_text' => $texts['robots'],
				'llms_mode'   => $settings['llms_mode'],
				'llms_text'   => $texts['llms'],
				'indexnow'    => $settings['indexnow'],
			),
			'conflict'          => KontrolWP_Connect_SEO::conflict(),
			'public'            => '0' !== (string) get_option( 'blog_public', '1' ),
			'robots_file_exists' => file_exists( ABSPATH . 'robots.txt' ),
			'robots_file_text'  => self::robots_file_text(),
			'robots_default'    => $default,
			'llms_auto'         => self::llms_auto(
				html_entity_decode( get_bloginfo( 'name' ), ENT_QUOTES, 'UTF-8' ),
				KontrolWP_Connect_SEO::usable_tagline( html_entity_decode( get_bloginfo( 'description' ), ENT_QUOTES, 'UTF-8' ) ),
				self::listing( 'page', 20, 'menu_order title', 'ASC' ),
				self::listing( 'post', 20, 'date', 'DESC' )
			),
			'urls'              => array(
				'robots' => home_url( '/robots.txt' ),
				'llms'   => home_url( '/llms.txt' ),
			),
		);
	}

	/** What WordPress prints before plugins change it. */
	private static function core_robots( $public ) {
		$site_path = wp_parse_url( site_url(), PHP_URL_PATH );
		$out       = "User-agent: *\n";
		if ( $public ) {
			$out .= 'Disallow: ' . $site_path . "/wp-admin/\n";
			$out .= 'Allow: ' . $site_path . "/wp-admin/admin-ajax.php\n";
		} else {
			$out .= "Disallow: /\n";
		}
		return $out;
	}

	public static function report_route() {
		return self::report();
	}

	/** Why nothing can be submitted right now, or an empty string. */
	private static function indexnow_blocked() {
		$seo      = KontrolWP_Connect_SEO::settings();
		$settings = self::settings();
		$conflict = KontrolWP_Connect_SEO::conflict();
		if ( '' !== $conflict ) {
			return $conflict . ' is active on this site, so KontrolWP does not submit pages.';
		}
		if ( empty( $seo['enabled'] ) || ! $settings['indexnow'] || '' === $settings['indexnow_key'] ) {
			return 'Switch on instant indexing for this site first.';
		}
		if ( '0' === (string) get_option( 'blog_public', '1' ) ) {
			return 'WordPress is set to discourage search engines, so there is nothing to submit.';
		}
		return '';
	}

	/** The latest submissions, and the key file search engines check. */
	public static function indexnow_route() {
		$settings = self::settings();
		$blocked  = self::indexnow_blocked();
		return array(
			'blocked' => $blocked,
			'key_url' => '' === $blocked ? home_url( '/' . $settings['indexnow_key'] . '.txt' ) : '',
			'log'     => self::indexnow_log(),
		);
	}

	/** Submit the named addresses, or every page when `all` is set, and wait for the answer. */
	public static function indexnow_submit_route( $request ) {
		$blocked = self::indexnow_blocked();
		if ( '' !== $blocked ) {
			return new WP_Error( 'kontrolwp_indexnow_off', $blocked, array( 'status' => 409 ) );
		}
		$body = $request->get_json_params();
		$body = is_array( $body ) ? $body : array();
		if ( ! empty( $body['all'] ) ) {
			if ( get_transient( 'kontrolwp_connect_indexnow_all' ) ) {
				return new WP_Error( 'kontrolwp_indexnow_recent', 'All pages were submitted a moment ago. Wait 10 minutes before doing it again, or search engines may ignore the site.', array( 'status' => 429 ) );
			}
			$urls = self::indexnow_all_urls();
		} else {
			$given = isset( $body['urls'] ) && is_array( $body['urls'] ) ? array_filter( $body['urls'], 'is_string' ) : array();
			$urls  = array();
			foreach ( $given as $value ) {
				$url = self::indexnow_url( $value, home_url() );
				if ( '' === $url ) {
					return new WP_Error( 'kontrolwp_indexnow_url', '"' . sanitize_text_field( substr( $value, 0, 200 ) ) . '" is not an address on this site.', array( 'status' => 400 ) );
				}
				$urls[] = $url;
			}
			$urls = array_values( array_unique( $urls ) );
			if ( ! $urls ) {
				return new WP_Error( 'kontrolwp_indexnow_url', 'Enter at least one address.', array( 'status' => 400 ) );
			}
			if ( count( $urls ) > self::INDEXNOW_MAX_URLS ) {
				return new WP_Error( 'kontrolwp_indexnow_url', 'Submit up to ' . self::INDEXNOW_MAX_URLS . ' addresses at a time.', array( 'status' => 400 ) );
			}
		}
		$entry = self::indexnow_send( $urls, true );
		if ( ! empty( $body['all'] ) && in_array( $entry['status'], array( 200, 202 ), true ) ) {
			set_transient( 'kontrolwp_connect_indexnow_all', 1, 10 * MINUTE_IN_SECONDS );
		}
		return self::indexnow_route();
	}

	/** The real robots.txt in the site folder, as far as the dashboard shows it; empty when there is none. */
	private static function robots_file_text() {
		$file = ABSPATH . 'robots.txt';
		if ( ! is_file( $file ) || ! is_readable( $file ) ) {
			return '';
		}
		$text = (string) file_get_contents( $file, false, null, 0, self::MAX_ROBOTS ); // phpcs:ignore WordPress.WP.AlternativeFunctions.file_get_contents_file_get_contents
		return str_replace( array( "\r\n", "\r" ), "\n", $text );
	}

	/**
	 * Delete the real robots.txt so WordPress answers for the address. Its
	 * rules move into the custom robots.txt first, unless custom rules are
	 * already set or the file would block the whole site, and a copy is kept
	 * in an option either way.
	 */
	public static function remove_robots_file_route() {
		$file = ABSPATH . 'robots.txt';
		if ( ! file_exists( $file ) ) {
			return self::report();
		}
		$text = self::robots_file_text();
		update_option( 'kontrolwp_connect_robots_file_backup', array( 'text' => $text, 'removed_at' => time() ), false );
		$texts = self::texts();
		if ( '' !== trim( $text ) && '' === trim( $texts['robots'] ) && '' === self::robots_error( $text ) ) {
			$settings                = self::settings();
			$settings['robots_mode'] = 'custom';
			update_option( self::OPTION, $settings, true );
			update_option( self::TEXTS_OPTION, array( 'robots' => $text, 'llms' => $texts['llms'] ), false );
		}
		if ( ! @unlink( $file ) ) { // phpcs:ignore WordPress.PHP.NoSilencedErrors.Discouraged,WordPress.WP.AlternativeFunctions.unlink_unlink
			return new WP_Error(
				'kontrolwp_robots_file',
				'The web server is not allowed to delete robots.txt in the site folder. Delete it with your host\'s file manager or FTP.',
				array( 'status' => 500 )
			);
		}
		return self::report();
	}

	public static function save_route( $request ) {
		$body = $request->get_json_params();
		$body = is_array( $body ) ? $body : array();
		$new  = self::clean( $body );
		$old  = self::settings();
		$texts = self::texts();

		$robots = isset( $body['robots_text'] ) && is_string( $body['robots_text'] ) ? $body['robots_text'] : $texts['robots'];
		$llms   = isset( $body['llms_text'] ) && is_string( $body['llms_text'] ) ? $body['llms_text'] : $texts['llms'];
		if ( 'custom' === $new['robots_mode'] ) {
			$error = self::robots_error( $robots );
			if ( '' !== $error ) {
				return new WP_Error( 'kontrolwp_invalid_robots', $error, array( 'status' => 400 ) );
			}
		}
		if ( strlen( $llms ) > self::MAX_LLMS ) {
			return new WP_Error( 'kontrolwp_invalid_llms', 'llms.txt can be up to ' . self::MAX_LLMS . ' characters.', array( 'status' => 400 ) );
		}
		// IndexNow needs a key that stays the same, so it is made once and kept.
		if ( $new['indexnow'] && '' === $new['indexnow_key'] ) {
			$new['indexnow_key'] = '' !== $old['indexnow_key'] ? $old['indexnow_key'] : wp_generate_password( 32, false, false );
		}
		if ( '' === $new['indexnow_key'] && '' !== $old['indexnow_key'] ) {
			$new['indexnow_key'] = $old['indexnow_key'];
		}
		update_option( self::OPTION, $new, true );
		update_option(
			self::TEXTS_OPTION,
			array(
				'robots' => str_replace( array( "\r\n", "\r" ), "\n", $robots ),
				'llms'   => str_replace( array( "\r\n", "\r" ), "\n", $llms ),
			),
			false
		);
		delete_transient( 'kontrolwp_connect_llms' );
		return self::report();
	}
}
