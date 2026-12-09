use super::*;

/// Every status the retry rule names, and those either side of its 5xx
/// range, for a request that changes nothing and one that creates a batch.
#[test]
fn a_request_is_retried_only_where_the_status_or_the_api_allows() {
    let cases = [
        (408, true),
        (409, true),
        (429, true),
        (499, false),
        (500, true),
        (529, true),
        (599, true),
        (600, false),
        (400, false),
        (401, false),
    ];
    for (status, repeatable_retried) in cases {
        assert_eq!(retried(status, None, true), repeatable_retried, "{status}");
        let shed = matches!(status, 429 | 529);
        assert_eq!(retried(status, None, false), shed, "{status} creating");
        assert!(!retried(status, Some(false), true), "{status} told not to");
        assert!(!retried(status, Some(false), false), "{status} told not to");
        assert!(retried(status, Some(true), true), "{status} told to");
        assert_eq!(retried(status, Some(true), false), shed, "{status} told to");
    }
}

fn usage(input: u64, write: u64, read: u64, output: u64) -> Usage {
    Usage {
        input,
        cache_creation: Some(write),
        cache_read: Some(read),
        output,
    }
}

#[track_caller]
fn assert_cost(model: &str, usage: &Usage, expected: f64) {
    let cost = rates(model).expect("a priced model").cost(usage);
    assert!((cost - expected).abs() < 1e-12, "{cost} is not {expected}");
}

/// Costs worked by hand from the list prices, halved for the batch: Haiku
/// 5.5's prompt is priced higher above 100,000 tokens, cache reads and
/// writes counted in, at, just below and just above that line.
#[test]
fn a_call_costs_its_tokens_at_the_batch_rate() {
    // 40000 × 0.10 + 20000 × 0.125 + 30000 × 0.01 + 10000 × 0.50 = 11800
    assert_cost(
        "claude-haiku-5-5",
        &usage(40_000, 20_000, 30_000, 10_000),
        0.0059,
    );
    // 12800, a prompt of 100,000 tokens
    assert_cost(
        "claude-haiku-5-5",
        &usage(50_000, 20_000, 30_000, 10_000),
        0.0064,
    );
    // 12799.9, a prompt of 99,999 tokens
    assert_cost(
        "claude-haiku-5-5",
        &usage(49_999, 20_000, 30_000, 10_000),
        0.006_399_95,
    );
    // 50001 × 0.50 + 20000 × 0.625 + 30000 × 0.05 + 10000 × 2.50 = 64000.5
    assert_cost(
        "claude-haiku-5-5",
        &usage(50_001, 20_000, 30_000, 10_000),
        0.032_000_25,
    );
    // 1000 × 2 + 2000 × 2.50 + 4000 × 0.10 + 500 × 10 = 12400
    assert_cost("claude-sonnet-5-5", &usage(1000, 2000, 4000, 500), 0.0062);
    let uncached = Usage {
        input: 1000,
        cache_creation: None,
        cache_read: None,
        output: 500,
    };
    assert_cost("claude-sonnet-5-5", &uncached, 0.0035);
    assert!(rates("claude-opus-5-5").is_none());
}
