const utils = require("./utils");

/** CheckOut Functions **/
$(document).ready(function () {
  function formatPaymentDisplay(str) {
    if (!str) return '';
    const s = String(str);
    const parts = s.split('.');
    const intStr = parts[0] === '' ? '0' : parts[0];
    const num = Number(intStr);
    const formattedInt = Number.isFinite(num) ? new Intl.NumberFormat('en-US').format(num) : intStr;
    if (parts.length > 1) {
      return formattedInt + '.' + parts[1];
    }
    return formattedInt;
  }

  function handlePaymentKey(key, isDueInput) {
    if (isDueInput) {
      if (key === 'del') {
        $('#refNumber').val((i, val) => val.slice(0, -1));
      } else if (key === 'ac') {
        $('#refNumber').val('');
      } else {
        $('#refNumber').val((i, val) => val + String(key));
      }
      return;
    }

    let cur = String($('#payment').val() || '');
    if (key === 'del') {
      cur = cur.slice(0, -1);
    } else if (key === 'ac') {
      cur = '';
    } else if (key === '.' || key === 'point') {
      if (!cur.includes('.')) {
        cur = cur === '' ? '0.' : cur + '.';
      }
    } else if (/^[0-9]$/.test(String(key))) {
      if (cur.includes('.')) {
        const decimals = cur.split('.')[1] || '';
        if (decimals.length < 2) {
          cur += String(key);
        }
      } else {
        if (cur === '0') {
          cur = String(key);
        } else {
          cur += String(key);
        }
      }
    }

    $('#payment').val(cur);
    $('#paymentText').val(formatPaymentDisplay(cur));
    $.fn.calculateChange();
  }

  /**
   * handle keypad button pressed.
   * @param {string} value - The keypad value to be processed.
   * @param {boolean} isDueInput - Indicates whether the input is for due payment.
   */
  $.fn.keypadBtnPressed = function (value, isDueInput) {
    handlePaymentKey(value, isDueInput);
  };

  /**
   * Format payment amount with commas when a point is pressed
   */
  $.fn.digits = function () {
    handlePaymentKey(".", false);
  };

  /**
   * Calculate and display the balance due using integer cents.
   */
  $.fn.calculateChange = function () {
    const payableRaw = String($("#payablePrice").val() || "").replace(/,/g, "").trim();
    const paymentRaw = String($("#payment").val() || "").replace(/,/g, "").trim();

    const payableCents = Math.round((parseFloat(payableRaw) || 0) * 100);
    const paymentCents = Math.round((parseFloat(paymentRaw) || 0) * 100);
    const diffCents = payableCents - paymentCents; // positive = due, negative/0 = change

    const isCredit = ($("#paymentModel .list-group-item.active").data("payment-type") || $(".list-group-item.active[data-payment-type]").data("payment-type")) == 4;
    const hasCustomer = $("#customer").val() && $("#customer").val() != "0";

    if (diffCents <= 0) {
      const changeAmount = (Math.abs(diffCents) / 100).toFixed(2);
      $("#change").text(changeAmount);
      $("#confirmPayment").show();
      $("#creditNotice").remove();
    } else if (isCredit || hasCustomer) {
      const dueAmount = (diffCents / 100).toFixed(2);
      $("#change").text("0.00 (Due: " + dueAmount + ")");
      $("#confirmPayment").show();
      if (!$("#creditNotice").length) {
        $("#confirmPayment").before('<div id="creditNotice" style="font-size:12px;color:#0e8045;margin-bottom:6px;font-weight:600;text-align:center;"><i class="fa fa-info-circle"></i> Credit Sale: Due balance will post to Customer Khata</div>');
      }
    } else {
      $("#change").text("0.00");
      $("#confirmPayment").hide();
      $("#creditNotice").remove();
    }
    if (typeof window.triggerInvalidatePendingSale === "function") {
      window.triggerInvalidatePendingSale();
    } else if (typeof window.triggerPosDraftSave === "function") {
      window.triggerPosDraftSave();
    }
  };

  $(".keypad-btn").off("click").on("click", function () {
    const key = $(this).data("val");
    const isdue = $(this).data("isdue");
    handlePaymentKey(key, isdue);
  });

  // Physical keyboard typing inside payment modal
  $(document).on("keydown", function (e) {
    if (!$("#paymentModel").is(":visible")) return;
    if ($(e.target).is("input:not(#paymentText), textarea, select")) return;

    const key = e.key;
    if ((key >= "0" && key <= "9") || key === ".") {
      e.preventDefault();
      handlePaymentKey(key, false);
    } else if (key === "Backspace" || key === "Delete") {
      e.preventDefault();
      handlePaymentKey("del", false);
    } else if (key === "Escape") {
      e.preventDefault();
      handlePaymentKey("ac", false);
    } else if (key === "Enter") {
      e.preventDefault();
      if ($("#confirmPayment").is(":visible") && !$("#confirmPayment").prop("disabled") && !$("#confirmPayment").hasClass("disabled")) {
        $("#confirmPayment").click();
      }
    }
  });

  // Paste handling inside payment modal
  $("#paymentModel").on("paste", function (e) {
    const clipboardData = (e.originalEvent || e).clipboardData;
    if (!clipboardData) return;
    const pasted = clipboardData.getData("text").trim();
    const num = parseFloat(pasted);
    if (!isNaN(num) && num >= 0) {
      e.preventDefault();
      const clean = pasted.includes(".") ? num.toFixed(Math.min(2, (pasted.split(".")[1] || "").length)) : String(Math.floor(num));
      $("#payment").val(clean);
      $("#paymentText").val(formatPaymentDisplay(clean));
      $.fn.calculateChange();
    }
  });

  /** Switch Views for Payment Options **/
  var $list = $("#paymentModel .list-group-item").on("click", function () {
    $list.removeClass("active");
    $(this).addClass("active");
    if (this.id == "check") {
      $("#cardInfo").show();
      $("#cardInfo .input-group-addon").text("Check Info");
      if ($("#payment").val() === "0") { $("#payment,#paymentText").val(""); }
    } else if (this.id == "card") {
      $("#cardInfo").show();
      $("#cardInfo .input-group-addon").text("Card Info");
      if ($("#payment").val() === "0") { $("#payment,#paymentText").val(""); }
    } else if (this.id == "cash") {
      $("#cardInfo").hide();
      if ($("#payment").val() === "0") { $("#payment,#paymentText").val(""); }
    } else if (this.id == "creditPaymentBtn") {
      $("#cardInfo").hide();
      var custVal = $("#customer").val();
      if (!custVal || custVal == "0") {
        if (typeof notiflix !== "undefined") {
          notiflix.Report.warning("Customer Required", "Credit / Khata sale requires selecting a registered customer from the customer dropdown first.", "Ok");
        }
      }
      if ($("#payment").val() === "") {
        $("#payment").val("0");
        $("#paymentText").val("0.00");
      }
    }
    $.fn.calculateChange();
  });
});