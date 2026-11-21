$(document).ready(function () {
  // The POS product list owns its filtering logic in pos.js. The on-screen
  // keyboard may update the input without emitting a native input event, so
  // forward its clicks to that single filter handler.
  $("body").on("click", "#jq-keyboard button", function () {
    if ($("#search").is(":focus")) {
      setTimeout(function () { $("#search").trigger("input"); }, 0);
    }
  });

  function searchOpenOrders() {
    var query = ($("#holdOrderInput").val() || "").trim().toLowerCase();
    $(".order").each(function () {
      var text = $(this).text().toLowerCase();
      var ref = String($(this).data("ref") || "").toLowerCase();
      var cust = String($(this).data("customer") || "").toLowerCase();
      if (!query || text.includes(query) || ref.includes(query) || cust.includes(query)) {
        $(this).show();
      } else {
        $(this).hide();
      }
    });
  }

  var $searchHoldOrder = $("#holdOrderInput").on("input", function () {
    searchOpenOrders();
  });

  $("body").on("click", ".holdOrderKeyboard .key", function () {
    if ($("#holdOrderInput").is(":focus")) {
      searchOpenOrders();
    }
  });

  function searchCustomerOrders() {
    if (typeof window.filterPosOrdersTable === "function") {
      window.filterPosOrdersTable();
      return;
    }
    var query = ($("#holdCustomerOrderInput").val() || "").trim().toLowerCase();
    $(".customer-order").each(function () {
      var text = $(this).text().toLowerCase();
      if (!query || text.includes(query)) {
        $(this).show();
      } else {
        $(this).hide();
      }
    });
  }

  $("#holdCustomerOrderInput").on("input", function () {
      searchCustomerOrders();
    }
  );

  $("body").on("click", ".customerOrderKeyboard .key", function () {
    if ($("#holdCustomerOrderInput").is(":focus")) {
      searchCustomerOrders();
    }
  });

});
